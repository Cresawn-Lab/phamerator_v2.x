getUsersThatCanView = function () {
  var activeDataset = Session.get("currentDataset");
  if (!activeDataset) {
    Session.set("usersThatCanView", []);
    return [];
  }
  Meteor.call("getUsersInRole", 'view', activeDataset, function (error, users) {
    if (!error) {
      Session.set("usersThatCanView", users);
    }
  });
  return Session.get("usersThatCanView") || [];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
let searchTimer = null;
let searchSeq = 0;

clearCollaborateSearch = function () {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  searchSeq += 1;
  Session.set("directoryMatches", []);
  Session.set("collaborateError", null);
};

function handleCollaborateResult(el) {
  return (error) => {
    if (!error) {
      getUsersThatCanView();
      if (el) {
        el.value = "";
        el.blur();
      }
      clearCollaborateSearch();
    } else {
      Session.set("collaborateError", error.reason || error.message || "Could not add collaborator.");
    }
  };
}

function addCollaboratorFromInput(rawVal, el) {
  const val = (rawVal || "").trim();
  Session.set("collaborateError", null);
  if (!val) return;

  const currentDataset = Session.get('currentDataset');
  if (!currentDataset) return;

  const cb = handleCollaborateResult(el);

  if (EMAIL_RE.test(val)) {
    Meteor.call("addUserToRoleByEmail", val, 'view', currentDataset, cb);
    return;
  }

  const parenMatch = /\(([^)]+)\)$/.exec(val);
  if (parenMatch) {
    const email = parenMatch[1].trim();
    if (EMAIL_RE.test(email)) {
      Meteor.call("addUserToRoleByEmail", email, 'view', currentDataset, cb);
      return;
    }
  }

  const matches = Session.get("directoryMatches") || [];
  if (matches.length === 1) {
    Meteor.call("addUserToRole", matches[0]._id, 'view', currentDataset, cb);
    return;
  }

  Session.set("collaborateError", "Select a user from the suggestions or enter a full email address.");
}

Template.editDatasetModal.onRendered(function () {
  getUsersThatCanView();
  clearCollaborateSearch();

  const el = document.getElementById('autocomplete-input');
  if (el) {
    el.addEventListener('input', function (e) {
      Session.set("collaborateError", null);
      const val = (e.target.value || "").trim();
      const currentDataset = Session.get("currentDataset");

      if (searchTimer) {
        clearTimeout(searchTimer);
        searchTimer = null;
      }

      if (!currentDataset || val.length < 3) {
        searchSeq += 1;
        Session.set("directoryMatches", []);
        return;
      }

      const seq = ++searchSeq;
      searchTimer = setTimeout(() => {
        Meteor.call("searchDirectoryUsersForDataset", currentDataset, val, function (error, users) {
          if (seq !== searchSeq) return;
          if (!error && Array.isArray(users)) {
            Session.set("directoryMatches", users);
          } else {
            Session.set("directoryMatches", []);
          }
        });
      }, 200);
    });

    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        addCollaboratorFromInput(el.value, el);
      } else if (e.key === 'Escape') {
        Session.set("directoryMatches", []);
      }
    });
  }
});

Template.editDatasetModal.onDestroyed(function () {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
});

Template.editDatasetModal.helpers({
  directoryMatches: function () {
    return Session.get("directoryMatches") || [];
  },
  collaborateError: function () {
    return Session.get("collaborateError");
  },
  usersThatCanView: function () {
    const users = Session.get("usersThatCanView");
    const owner = Meteor.user();
    if (users != null) {
      const ownerId = owner?._id;
      return users.filter(function (u) {
        return u._id !== ownerId;
      });
    }
    return [];
  },
  currentDataset: function () {
    return Session.get("currentDataset");
  },
  owner: function () {
    return Meteor.user();
  },
  ownerDisplay: function () {
    const user = Meteor.user();
    if (!user) return "";
    const name = user.name || user.profile?.name || user.username || "Owner";
    const email = user.emails?.[0]?.address;
    return email ? `${name} (${email})` : name;
  }
})

Template.editDatasetModal.events({
  "click .collaborator-suggestion": function (e) {
    e.preventDefault();
    const userId = e.currentTarget.dataset.id;
    const currentDataset = Session.get('currentDataset');
    if (!userId || !currentDataset) return;
    const el = document.getElementById('autocomplete-input');
    Meteor.call("addUserToRole", userId, 'view', currentDataset, handleCollaborateResult(el));
  },
  "click #add-collaborator-btn": function () {
    const el = document.getElementById('autocomplete-input');
    if (el) {
      addCollaboratorFromInput(el.value, el);
    }
  },
  "click .badge .close, click .badge i": function (e, template) {
    const badge = e.currentTarget.closest('.badge') || e.target.closest('.badge');
    const id = badge ? badge.dataset.id : null;
    if (!id) return;

    const currentDataset = Session.get("currentDataset");
    if (!currentDataset) return;

    // Call a meteor method to remove this user from the role
    Meteor.call("removeUserFromRole", id, 'view', currentDataset, (error, result) => {
      if (!error) {
        getUsersThatCanView();
      }
    });
  }
});
