import { TMDomains } from "/imports/api/collections";
import { TRNAs } from "/imports/api/collections";
import { Datasets } from "/imports/api/collections";
import { Genomes } from "/imports/api/collections";
import { Phams } from "/imports/api/collections";
import { Domains } from "/imports/api/collections";
import { Genes } from "/imports/api/collections";
import { Proteins } from "/imports/api/collections";
import { Roles } from 'meteor/alanning:roles';
import { check, Match } from "meteor/check";
import crypto from 'crypto';

const VALID_DATASET_NAME = /^[a-zA-Z0-9_\-]+$/;
const ALLOWED_COLLABORATE_ROLES = ['view'];
const collaborateRateLimits = new Map();
const MAX_COLLABORATE_RATE_LIMIT_ENTRIES = 5000;

function checkCollaborateRateLimit(userId, action, maxRequests, windowMs, errorMessage) {
  const now = Date.now();
  const key = `${action}:${userId}`;
  let timestamps = collaborateRateLimits.get(key) || [];
  timestamps = timestamps.filter(ts => now - ts < windowMs);

  if (timestamps.length >= maxRequests) {
    collaborateRateLimits.set(key, timestamps);
    throw new Meteor.Error('429', errorMessage);
  }

  timestamps.push(now);
  collaborateRateLimits.set(key, timestamps);

  if (collaborateRateLimits.size > MAX_COLLABORATE_RATE_LIMIT_ENTRIES) {
    for (const [k, list] of collaborateRateLimits) {
      const active = list.filter(ts => now - ts < windowMs);
      if (active.length === 0) {
        collaborateRateLimits.delete(k);
      } else {
        collaborateRateLimits.set(k, active);
      }
    }
    while (collaborateRateLimits.size > MAX_COLLABORATE_RATE_LIMIT_ENTRIES) {
      const oldestKey = collaborateRateLimits.keys().next().value;
      if (!oldestKey) break;
      collaborateRateLimits.delete(oldestKey);
    }
  }
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildDatasetOwnerConditions(user) {
  const conditions = [];
  if (!user) return conditions;
  if (user.username) conditions.push({ owner: user.username });
  if (user.emails && Array.isArray(user.emails)) {
    user.emails.forEach(e => {
      if (e && e.address) {
        const escaped = escapeRegExp(e.address.trim());
        conditions.push({ owner: new RegExp(`^${escaped}$`, 'i') });
      }
    });
  }
  return conditions;
}

/**
 * Check if the user is authorized to view data for a specific dataset
 * (either marked public: true, user is the dataset owner, or user has 'view'/'owner' scope in alanning:roles).
 */
export async function canViewDataset(userId, dataset) {
  if (!dataset) return false;
  const d = await Datasets.findOneAsync({ name: dataset, public: true });
  if (d) return true;
  if (!userId) return false;

  // Check if user is the dataset owner
  const user = await Meteor.users.findOneAsync({ _id: userId });
  const ownerConditions = buildDatasetOwnerConditions(user);
  if (ownerConditions.length > 0) {
    const isOwner = await Datasets.findOneAsync({
      name: dataset,
      $or: ownerConditions
    });
    if (isOwner) return true;
  }

  const viewScopes = await Roles.getScopesForUserAsync(userId, "view");
  if (viewScopes.includes(dataset)) return true;
  const ownerScopes = await Roles.getScopesForUserAsync(userId, "owner");
  return ownerScopes.includes(dataset);
}

async function isDatasetOwner(actingUserId, group) {
  if (await Roles.userIsInRoleAsync(actingUserId, 'owner', group)) {
    return true;
  }
  const user = await Meteor.users.findOneAsync(
    { _id: actingUserId },
    { fields: { username: 1, 'emails.address': 1 } }
  );
  const ownerConditions = buildDatasetOwnerConditions(user);
  if (ownerConditions.length === 0) return false;
  const ownedDataset = await Datasets.findOneAsync(
    { name: group, $or: ownerConditions },
    { fields: { _id: 1 } }
  );
  return !!ownedDataset;
}

async function assertDatasetCollaborateOwner(actingUserId, role, group) {
  if (!actingUserId) throw new Meteor.Error('401', 'Not logged in');
  if (!ALLOWED_COLLABORATE_ROLES.includes(role)) throw new Meteor.Error('400', 'Invalid role');
  if (!VALID_DATASET_NAME.test(group)) throw new Meteor.Error('400', 'Invalid dataset name');
  const isOwner = await isDatasetOwner(actingUserId, group);
  if (!isOwner) throw new Meteor.Error('403', 'Not authorized: You must be an owner of this dataset.');
}

async function grantDatasetRole(targetUserId, role, group) {
  await Roles.addUsersToRolesAsync(targetUserId, role, group);
  const key = `selectedData.${group}`;
  await Meteor.users.updateAsync(
    { _id: targetUserId, [key]: { $exists: false } },
    { $set: { [key]: { genomeMaps: [] } } }
  );
}

Meteor.methods({
  "generateApiKey": async function () {
    if (!this.userId) throw new Meteor.Error('401', 'Not logged in');

    // Generate a cryptographically secure 32-character API key
    const apiKey = crypto.randomBytes(24).toString('base64url');

    // Hash the key for secure storage
    const hashedKey = crypto.createHash('sha256').update(apiKey).digest('hex');

    // Set the apikey array. Note: replacing existing keys since only 1 key is supported.
    await Meteor.users.updateAsync(
      { _id: this.userId },
      { $set: { "apiKeys": [{ name: "default", key: hashedKey, lastUsed: new Date() }] } }
    );

    // Return the plaintext key only once to the user
    return apiKey;
  },
  "deleteApiKey": async function () {
    if (!this.userId) throw new Meteor.Error('401', 'Not logged in');

    await Meteor.users.updateAsync(
      { _id: this.userId },
      { $unset: { "apiKeys": "" } }
    );
  },
  "userExists": async function (username) {
    check(username, String);
    if (!this.userId) throw new Meteor.Error('401', 'Not logged in');
    return !!await Meteor.users.findOneAsync({
      username: username
    });
  },
  "addUserToRole": async function (user, role, group) {
    check(user, Match.OneOf(String, Object));
    check(role, String);
    check(group, String);
    await assertDatasetCollaborateOwner(this.userId, role, group);

    const targetUserId = typeof user === 'object' ? user._id : user;
    check(targetUserId, String);
    await grantDatasetRole(targetUserId, role, group);
  },
  "addUserToRoleByEmail": async function (email, role, group) {
    check(email, String);
    check(role, String);
    check(group, String);
    await assertDatasetCollaborateOwner(this.userId, role, group);

    checkCollaborateRateLimit(
      this.userId,
      'addUserToRoleByEmail',
      10,
      60 * 1000,
      'Too many collaborator lookup requests. Please wait a minute and try again.'
    );

    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      throw new Meteor.Error('400', 'Please enter a valid email address.');
    }

    const escaped = escapeRegExp(normalizedEmail);
    const targetUser = await Meteor.users.findOneAsync(
      { 'emails.address': new RegExp(`^${escaped}$`, 'i') },
      { fields: { _id: 1, name: 1, username: 1, 'profile.name': 1, 'emails.address': 1 } }
    );
    if (!targetUser) {
      throw new Meteor.Error('404', `No Phamerator account found for "${normalizedEmail}". Ask them to sign in at least once first.`);
    }

    await grantDatasetRole(targetUser._id, role, group);

    return {
      _id: targetUser._id,
      name: targetUser.name || targetUser.profile?.name || targetUser.username || 'Unknown',
      email: targetUser.emails?.[0]?.address || normalizedEmail
    };
  },
  "removeUserFromRole": async function (user, role, group) {
    check(user, Match.OneOf(String, Object));
    check(role, String);
    check(group, String);
    await assertDatasetCollaborateOwner(this.userId, role, group);

    const targetUserId = typeof user === 'object' ? user._id : user;
    check(targetUserId, String);
    await Roles.removeUsersFromRolesAsync(targetUserId, role, group);
    await Meteor.users.updateAsync({ _id: targetUserId }, { $set: { "preferredDataset": "" } });
  },
  "getUsersInRole": async function (role, group) {
    check(role, String);
    check(group, String);
    if (!this.userId) throw new Meteor.Error('401', 'Not logged in');
    if (!['view', 'owner'].includes(role)) throw new Meteor.Error('400', 'Invalid role');
    if (!VALID_DATASET_NAME.test(group)) throw new Meteor.Error('400', 'Invalid dataset name');
    const isOwner = await isDatasetOwner(this.userId, group);
    if (!isOwner) throw new Meteor.Error('403', 'Not authorized: You must be an owner of this dataset.');

    const cursor = await Roles.getUsersInRoleAsync(role, group, {
      queryOptions: { fields: { _id: 1, name: 1, username: 1, 'profile.name': 1, 'emails.address': 1 } }
    });
    const users = await cursor.fetchAsync();
    return users.map(u => ({
      _id: u._id,
      name: u.name || u.profile?.name || u.username || 'Unknown',
      email: u.emails?.[0]?.address || ''
    }));
  },
  "searchDirectoryUsersForDataset": async function (group, query) {
    check(group, String);
    check(query, String);
    if (!this.userId) throw new Meteor.Error('401', 'Not logged in');
    if (!VALID_DATASET_NAME.test(group)) throw new Meteor.Error('400', 'Invalid dataset name');
    const isOwner = await isDatasetOwner(this.userId, group);
    if (!isOwner) throw new Meteor.Error('403', 'Not authorized: You must be an owner of this dataset.');

    checkCollaborateRateLimit(
      this.userId,
      'searchDirectoryUsersForDataset',
      30,
      60 * 1000,
      'Too many directory searches. Please slow down and try again.'
    );

    const trimmed = query.trim().slice(0, 100);
    if (trimmed.length < 3) return [];

    const safeRegex = new RegExp(escapeRegExp(trimmed), 'i');

    const viewersCursor = await Roles.getUsersInRoleAsync('view', group, {
      queryOptions: { fields: { _id: 1 } }
    });
    const viewers = await viewersCursor.fetchAsync();
    const excludedIds = [this.userId, ...viewers.map(u => u._id)];

    const users = await Meteor.users.find(
      {
        _id: { $nin: excludedIds },
        'profile.includeInDirectory': true,
        $or: [
          { name: safeRegex },
          { 'profile.name': safeRegex },
          { username: safeRegex },
          { 'emails.address': safeRegex }
        ]
      },
      {
        fields: { name: 1, 'emails.address': 1, username: 1, 'profile.name': 1 },
        limit: 15,
        sort: { name: 1 }
      }
    ).fetchAsync();

    return users.map(u => ({
      _id: u._id,
      name: u.name || u.profile?.name || u.username || 'Unknown',
      email: u.emails?.[0]?.address || ''
    })).filter(u => !!u.email);
  },
  "setIncludeInDirectory": async function (include) {
    check(include, Boolean);
    if (!this.userId) throw new Meteor.Error('401', 'Not logged in');
    await Meteor.users.updateAsync(
      { _id: this.userId },
      { $set: { 'profile.includeInDirectory': include } }
    );
    return true;
  },
  "getBlastAlignments": async function (queryPhageID, subjectPhageID, dataset) {
    check(queryPhageID, String);
    check(subjectPhageID, String);
    check(dataset, String);

    const authorized = await canViewDataset(this.userId, dataset);
    if (!authorized) {
      throw new Meteor.Error('403', `Not authorized to view dataset '${dataset}'`);
    }

    const blastHost = process.env.BLAST_URL || 'http://blast-wrapper:8080';
    const blastUrl = blastHost.startsWith('http://') || blastHost.startsWith('https://')
      ? blastHost
      : `http://${blastHost}:8080`;

    const response = await fetch(blastUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: queryPhageID,
        subject: subjectPhageID,
        dataset: dataset
      }),
      signal: AbortSignal.timeout(300000)
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Meteor.Error('500', `BLAST computation error: ${errorText}`);
    }

    return await response.json();
  },
  "getGeneSequence": async function (dataset, phagename, start, stop, direction) {
    check(dataset, String);
    check(phagename, String);
    check(start, Number);
    check(stop, Number);
    check(direction, String);

    const authorized = await canViewDataset(this.userId, dataset);
    if (!authorized) {
      throw new Meteor.Error('403', `Not authorized to view dataset '${dataset}'`);
    }

    const genome = await Genomes.findOneAsync(
      { phagename: phagename, dataset: dataset },
      { fields: { sequence: 1 } }
    );
    if (!genome || !genome.sequence) return "";

    const seq = genome.sequence;
    if (direction === "forward") {
      return seq.slice(start - 1, stop);
    } else {
      const complementMap = { 'A': 'T', 'T': 'A', 'C': 'G', 'G': 'C', 'a': 't', 't': 'a', 'c': 'g', 'g': 'c' };
      const slice = seq.slice(stop - 1, start);
      return slice.split('').reverse().map(b => complementMap[b] || b).join('');
    }
  },
  "getDatasetsIView": async function () {
    const userId = this.userId || Meteor.userId();
    if (!userId) return [];
    const scopes = await Roles.getScopesForUserAsync(userId, "view");

    // Fetch all public datasets
    const publicDatasets = await Datasets.find({ public: true }, { fields: { name: 1 } }).fetchAsync();
    const publicNames = publicDatasets.map(d => d.name);

    // Combine scopes with public datasets and return unique set
    return [...new Set([...scopes, ...publicNames])];
  },
  "getDatasetsIOwn": async function () {
    const userId = this.userId || Meteor.userId();
    if (!userId) return [];
    return await Roles.getScopesForUserAsync(userId, "owner");
  },
  "updatePreferredDataset": async function (dataset) {
    check(dataset, String);
    const userId = this.userId || Meteor.userId();
    if (!userId) return;

    if (await canViewDataset(userId, dataset)) {
      await Meteor.users.upsertAsync({ _id: userId }, { $set: { "preferredDataset": dataset } });
    }
  },

  "updateSelectedData": async function (message, dataset, phagename, addGenome) {
    check(dataset, String);
    check(phagename, String);
    check(addGenome, Match.Maybe(Boolean));
    const userId = this.userId || Meteor.userId();
    if (!userId) return;
    if (!VALID_DATASET_NAME.test(dataset)) throw new Meteor.Error('400', 'Invalid dataset name');
    if (!await canViewDataset(userId, dataset)) throw new Meteor.Error('403', 'Not authorized');

    const userDoc = await Meteor.users.findOneAsync({ _id: userId }, { fields: { selectedData: 1 } });
    let selectedData = userDoc?.selectedData || {};
    if (!selectedData[dataset]) {
      selectedData[dataset] = { genomeMaps: [] };
      await Meteor.users.upsertAsync({ _id: userId }, { $set: { selectedData: selectedData } });
    }
    const userDoc2 = await Meteor.users.findOneAsync({ _id: userId }, { fields: { selectedData: 1 } });
    let genomeMaps = userDoc2?.selectedData?.[dataset]?.genomeMaps || [];

    if (phagename === "") {
      selectedData[dataset] = { genomeMaps: [] };
      await Meteor.users.upsertAsync({ _id: userId }, { $set: { selectedData: selectedData } });
    }

    else if (addGenome === true && genomeMaps.indexOf(phagename) === -1) {
      genomeMaps.push(phagename);
      selectedData[dataset] = { genomeMaps: genomeMaps };
      await Meteor.users.upsertAsync({ _id: userId }, { $set: { selectedData: selectedData } });
    }
    else if (addGenome === false) {
      var index = genomeMaps.indexOf(phagename);
      if (index > -1) {
        genomeMaps.splice(index, 1);
        selectedData[dataset] = { genomeMaps: genomeMaps };
        await Meteor.users.upsertAsync({ _id: userId }, { $set: { selectedData: selectedData } });
      }
    }
  },
  "updateSubclusterFavorites": async function (dataset, subcluster, addFavorite) {
    check(dataset, String);
    check(subcluster, Match.OneOf(String, Number));
    check(addFavorite, Boolean);
    const userId = this.userId || Meteor.userId();
    if (!userId) return;
    if (!VALID_DATASET_NAME.test(dataset)) throw new Meteor.Error('400', 'Invalid dataset name');
    if (!await canViewDataset(userId, dataset)) throw new Meteor.Error('403', 'Not authorized');

    const path = `selectedData.${dataset}.subclusterFavorites`;
    const userDoc = await Meteor.users.findOneAsync({ _id: userId }, { fields: { [path]: 1 } });
    let favorites = userDoc?.selectedData?.[dataset]?.subclusterFavorites || [];

    if (addFavorite === true && !favorites.includes(subcluster)) {
      favorites.push(subcluster);
      await Meteor.users.updateAsync({ _id: userId }, { $set: { [path]: favorites } });
    }
    else if (addFavorite === false && favorites.includes(subcluster)) {
      favorites = favorites.filter(f => f !== subcluster);
      await Meteor.users.updateAsync({ _id: userId }, { $set: { [path]: favorites } });
    }
  },

  "updateNewTermsAndPolicies": async function () {
    if (!Meteor.userId()) return;
    // initialize selectedData.featureDiscovery if it doesn't exist
    await Meteor.users.updateAsync({ _id: Meteor.userId() }, { $set: { 'newTermsAndPolicies': false } });
  },
  sendVerificationLink() {
    let userId = Meteor.userId();
    if (userId) {
      return Accounts.sendVerificationEmail(userId);
    }
  },

  "getphams": async function (currentDataset) {
    check(currentDataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, currentDataset)) return [];

    let phams = await Phams.find({ dataset: currentDataset }).fetchAsync();

    // Fallback: If no phams found in Phams collection, compute them from Genomes
    if (!phams || phams.length === 0) {
      console.log("Phams collection empty for", currentDataset, "- computing from Genomes...");
      const stats = await Genomes.rawCollection().aggregate([
        { $match: { dataset: currentDataset } },
        { $unwind: "$genes" },
        { $group: { _id: "$genes.phamName", size: { $sum: 1 } } }
      ]).toArray();

      // Transform aggregation result to expected format: { PhamID: "123", size: 10 }
      phams = stats.map(s => ({ PhamID: s._id, size: s.size }));
    }

    let phamsObj = phams.reduce(function (o, currentArray) {
      let n = currentArray.PhamID;
      let v = currentArray.size;
      o[n] = v;
      return o
    }, {});
    return phamsObj;
  },

  "get_clusters_by_pham": async function (dataset, phamname) {
    check(dataset, String);
    check(phamname, Match.OneOf(String, Number));

    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, dataset)) return [];

    let selectedClusterMembers = []; //array of objects of form {cluster: "A1", phages: ['L5', 'D29', ...]}

    console.log(`[get_clusters_by_pham] Called with dataset: '${dataset}', phamname: '${phamname}'`);

    if (phamname) {
      const numericPhamName = !isNaN(Number(phamname)) ? Number(phamname) : phamname;
      const phamNameStr = String(phamname);

      const matchingGenes = await Genes.find({
        dataset: dataset,
        $or: [
          { phamName: phamname },
          { phamName: numericPhamName },
          { phamName: phamNameStr }
        ]
      }, { fields: { phageID: 1, phagename: 1 } }).fetchAsync(); // asking for all variants to be safe in logs

      // the user had g.PhageID in the map, so we'll check multiple properties to be safe
      const phageNames = [...new Set(matchingGenes.map(g => g.phageID))].filter(Boolean);

      console.log(`[get_clusters_by_pham] Extracted unique Phage/Genome Identifiers:`, phageNames);

      if (phageNames.length === 0) {
        console.log(`[get_clusters_by_pham] Returning empty array because no underlying phage identifiers were found.`);
        return [];
      }

      const phamclusters = await Genomes.find({
        dataset: dataset,
        // Using $or to try matching the id against phagename, name, or phageID just in case!
        $or: [
          { phagename: { $in: phageNames } },
          { phageID: { $in: phageNames } },
          { name: { $in: phageNames } }
        ]
      }, { sort: { cluster: 1, subcluster: 1 }, fields: { _id: false, phagename: 1, name: 1, phageID: 1, cluster: 1, subcluster: 1, clusterSubcluster: 1 } }).fetchAsync();

      console.log(`[get_clusters_by_pham] Genomes found matching those identifiers: ${phamclusters.length}`);
      if (phamclusters.length > 0) {
        console.log(`[get_clusters_by_pham] Example matched Genome structure:`, phamclusters[0]);
      }

      phamclusters.forEach(function (x) {
        // Find whichever name property it actually possesses
        const actualPhageName = x.phagename || x.name || x.phageID || "Unknown_Phage";

        // Use clusterSubcluster field if available, otherwise intelligently combine cluster + subcluster
        // while avoiding appending subcluster if it already contains the cluster prefix (e.g. A + A1 -> AA1)
        let clusterName = x.clusterSubcluster;
        if (!clusterName) {
          let cl = x.cluster || "";
          let sub = x.subcluster || "";
          if (sub && String(sub).startsWith(cl)) {
            clusterName = String(sub);
          } else {
            clusterName = cl + String(sub);
          }
        }

        if (!x.cluster || x.cluster === "") {
          clusterName = "Singletons";
        }

        let thiscluster = selectedClusterMembers.find(y => y.cluster === clusterName);

        if (thiscluster === undefined) {
          thiscluster = {};
          thiscluster.cluster = clusterName;
          thiscluster.rawCluster = x.cluster || "";
          thiscluster.rawSubcluster = x.subcluster || "";
          thiscluster.phages = [];
          thiscluster.phages.push(actualPhageName);
          thiscluster.phages.sort();
          selectedClusterMembers.push(thiscluster);
        }
        else {
          thiscluster.phages.push(actualPhageName);
          thiscluster.phages.sort();
          selectedClusterMembers[selectedClusterMembers.indexOf(thiscluster)] = thiscluster;
        }
      });

      // Apply Phamerator's custom sorting algorithm
      selectedClusterMembers.sort(function (a, b) {
        // 1. Singletons (empty string or matching name) always first
        if (a.rawCluster === "" || a.cluster === "Singletons") return -1;
        if (b.rawCluster === "" || b.cluster === "Singletons") return 1;

        // 2. Single letter strings come before multi-letter strings
        if (a.rawCluster.length !== b.rawCluster.length) {
          return a.rawCluster.length - b.rawCluster.length;
        }

        // 3. Alphabetical sort for strings of the same length
        let clusterCmp = a.rawCluster.localeCompare(b.rawCluster);
        if (clusterCmp !== 0) return clusterCmp; // Only use alphabetical tie-breaker if they are different

        // 4. Numerical sort for subclusters
        let numA = parseInt(a.rawSubcluster.toString().replace(/[^0-9]/g, ''), 10);
        let numB = parseInt(b.rawSubcluster.toString().replace(/[^0-9]/g, ''), 10);

        let isNumA = !isNaN(numA);
        let isNumB = !isNaN(numB);

        if (isNumA && isNumB) {
          if (numA !== numB) return numA - numB;
        }

        return a.rawSubcluster.toString().localeCompare(b.rawSubcluster.toString());
      });

      console.log(`[get_clusters_by_pham] Final Selected Cluster array length: ${selectedClusterMembers.length}`);
      return selectedClusterMembers;
    }
    return [];
  },

  "get_genes_by_domain": async function (domainID, dataset) {
    check(domainID, String);
    check(dataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, dataset)) return [];
    return await Domains.find({ dataset: dataset, DomainID: domainID }).fetchAsync();
  },

  "get_tRNAs_by_phage": async function (PhageID, dataset) {
    check(PhageID, String);
    check(dataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, dataset)) return [];
    let tRNAs = await TRNAs.find({ dataset: dataset, PhageID: PhageID }).fetchAsync();
    return tRNAs;
  },

  "get_all_domains_by_query": async function (domainDescription, dataset) {
    check(domainDescription, String);
    check(dataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, dataset)) return [];
    const safeRegex = new RegExp(domainDescription.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    return await Domains.find({ description: safeRegex, dataset: dataset }, { sort: { geneID: 1 } }).fetchAsync();
  },

  "get_domains_by_query": async function (domainDescription, dataset) {
    check(domainDescription, String);
    check(dataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, dataset)) return [];
    const safeRegex = new RegExp(domainDescription.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    // get all the DomainIDs whose description matches the query
    const domainIDs = await Domains.rawCollection().distinct('DomainID', { description: safeRegex, dataset: dataset });

    const domains = await Promise.all(domainIDs.map(async (domainID) => {
      const d = await Domains.findOneAsync({ DomainID: domainID, dataset: dataset }, { domainID: true, description: true });
      return d;
    }));

    return domains;
  },

  "get_domains_by_gene": async function (geneID, dataset) {
    check(geneID, String);
    check(dataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, dataset)) return [];
    let domains = await Domains.find({ geneID: geneID, dataset: dataset }).fetchAsync();
    domains.forEach(function (d) {
      d.domainLink = "https://www.ncbi.nlm.nih.gov/Structure/cdd/cddsrv.cgi?uid=" + d.DomainID;
    });
    return domains;
  },

  "get_tm_domains_by_gene": async function (geneID, dataset) {
    check(geneID, String);
    check(dataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, dataset)) return [];
    let tmdomains = await TMDomains.find({ geneID: geneID, dataset: dataset }).fetchAsync();
    return tmdomains;
  },

  "getlargestphamsize": async function () {
    const pham = await Phams.findOneAsync({}, { sort: { size: -1 } });
    return pham ? pham.size : 0;
  },

  "get_number_of_domains": async function (geneID, dataset) {
    check(geneID, String);
    check(dataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, dataset)) return { "geneID": geneID, "domainsCount": 0 };
    const domainsCount = await Domains.find({ geneID: geneID, dataset: dataset }).countAsync();
    return { "geneID": geneID, "domainsCount": domainsCount };
  },

  "get_number_of_genomes": async function () {
    const genomeCount = await Genomes.find({ dataset: "Actino_Draft" }).countAsync();
    console.log("get_number_of_genomes", genomeCount);
    return genomeCount;
  },


  "getclusters": async function (currentDataset) {
    check(currentDataset, String);
    const userId = this.userId || Meteor.userId();
    if (!await canViewDataset(userId, currentDataset)) return [];

    // Optimize: Single query to retrieve all required phage metadata instantly
    const allPhages = await Genomes.find(
      { dataset: currentDataset },
      { fields: { _id: 1, phagename: 1, cluster: 1, subcluster: 1, clusterSubcluster: 1, genomelength: 1, phageID: 1 } }
    ).fetchAsync();

    // Grouping by cluster -> subcluster natively
    let clustersMap = {};
    for (const p of allPhages) {
      const c = p.cluster || "";
      const sc = p.subcluster || "";

      if (!clustersMap[c]) clustersMap[c] = {};
      if (!clustersMap[c][sc]) {
        clustersMap[c][sc] = {
          clusterDisplayName: p.clusterSubcluster || (c === "" ? "Singletons" : c + sc),
          phages: []
        };
      }
      clustersMap[c][sc].phages.push(p);
    }

    let clusters = [];

    let clusterNames = Object.keys(clustersMap).sort(function (a, b) {
      if (a === "") return -1;
      if (b === "") return 1;
      if (a.length !== b.length) return a.length - b.length;
      return a.localeCompare(b);
    });

    for (const c of clusterNames) {
      let subClusterNames = Object.keys(clustersMap[c]).sort(function (a, b) {
        let numA = parseInt(a.replace(/[^0-9]/g, ''), 10);
        let numB = parseInt(b.replace(/[^0-9]/g, ''), 10);
        let isNumA = !isNaN(numA);
        let isNumB = !isNaN(numB);

        if (isNumA && isNumB) {
          if (numA !== numB) return numA - numB;
        }
        return a.localeCompare(b);
      });

      for (const sc of subClusterNames) {
        let phages = clustersMap[c][sc].phages;
        phages.sort((a, b) => a.phagename.localeCompare(b.phagename));

        clusters.push({
          name: clustersMap[c][sc].clusterDisplayName,
          cluster: c,
          subcluster: sc,
          phages: phages
        });
      }
    }

    return clusters;
  }
});
