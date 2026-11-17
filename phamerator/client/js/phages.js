import { Datasets } from "/imports/api/collections";
import { ReactiveVar } from 'meteor/reactive-var';
import { TRNAs } from "/imports/api/collections";
import { Genes } from "/imports/api/collections";
import { Genomes } from "/imports/api/collections";
import { Phams } from "/imports/api/collections";
import { Proteins } from "/imports/api/collections";
import { Domains } from "/imports/api/collections";
import Clipboard from 'clipboard';
import d3 from 'd3';

let isTransitioning = false;

/**
 * Helper to parse SVG transform strings since d3.transform was removed in D3 v4
 */
// Function to adjust SVG height based on content
function adjust_map_height(useBBox = false) {
  if (typeof svgMap !== 'undefined' && svgMap && svgMap.node()) {
    // Calculate a safe minimum height based on the number of genomes
    var genomeCount = selectedGenomes.find().count();
    var minHeight = (genomeCount * 300) + 80;

    var newHeight = minHeight;

    if (useBBox) {
      var bbox = svgMap.node().getBBox();
      if (bbox && bbox.height > 0) {
        var contentHeight = Math.ceil(bbox.y + bbox.height + 40);
        newHeight = Math.max(minHeight, contentHeight);
      }
    }
    
    // Only update if the change is significant to avoid jitter
    var currentHeight = +svgMap.attr("height") || 0;
    if (Math.abs(newHeight - currentHeight) > 10) {
        svgMap.attr("height", newHeight);
    }
  }
}

// Function to adjust SVG width dynamically so horizontally shifted genomes remain fully visible and scrollable
function adjust_map_width() {
  if (typeof svgMap !== 'undefined' && svgMap && svgMap.node()) {
    var maxX = 0;
    var mapGroupX = 0;
    var mapGroupEl = d3.select("#mapGroup");
    if (!mapGroupEl.empty() && mapGroupEl.node()) {
      mapGroupX = getTranslate(mapGroupEl).translate[0] || 0;
    }

    d3.selectAll(".phages").each(function (d) {
      if (d && d.genomelength) {
        var tx = getTranslate(d3.select(this)).translate[0] || 0;
        var totalX = tx + mapGroupX;
        maxX = Math.max(maxX, totalX + (d.genomelength / 10));
      }
    });

    // Add just 10px buffer to prevent the rightmost ruler tick/border from being cut off
    var neededWidth = Math.ceil(maxX + 10);
    var currentWidth = +svgMap.attr("width") || 0;
    if (Math.abs(neededWidth - currentWidth) > 5) {
      svgMap.attr("width", neededWidth);
    }
  }
}

function getTranslate(selection) {
  const transform = selection.attr("transform");
  if (!transform) return { translate: [0, 0] };
  const match = transform.match(/translate\(([^,)]+)[, ]*([^)]+)?\)/);
  if (!match) return { translate: [0, 0] };
  return {
    translate: [
      parseFloat(match[1]) || 0,
      parseFloat(match[2]) || 0
    ]
  };
}


var clipboard = new Clipboard('.btn-copy-link');
clipboard.on('success', function (e) {
  M.toast({ html: 'sequence copied!', displayLength: 1000 });
  e.clearSelection();
});

Template.phages.onCreated(function () {
});

genomesWithSeqHandlers = [];

let last_known_scroll_position = 0;
let ticking = false;

function updateStickyLabels(scroll_pos) {
  // Pin the phage name labels to the left as the user scrolls horizontally
  d3.selectAll('.phages').each(function () {
    var phageGroup = d3.select(this);
    var t = getTranslate(phageGroup).translate[0] || 0;
    var localX = Math.max(0, scroll_pos - t);
    phageGroup.select('text.phagename').attr('transform', 'translate(' + localX + ', -120)');
  });
}

// This listener is now moved to the specific map container in onRendered for horizontal stickiness

adjust_skew_all = function () {
  var phages = d3.selectAll(".phages");
  phages.each(function (d) {
    adjust_skew(null, this);
  });
  adjust_map_width();
}

var blastAlignmentsOutstanding = 0;
var failedBlastPairs = [];

function updateBlastBanners() {
  var $queue = $("#blast-queue-banner");
  var $error = $("#blast-error-banner");
  var $svg = $("#svg-genome-map");

  if (blastAlignmentsOutstanding > 0) {
    $("#blast-queue-text").text(
      blastAlignmentsOutstanding +
        " alignment pair" +
        (blastAlignmentsOutstanding === 1 ? "" : "s") +
        " remaining in queue…"
    );
    $queue.removeClass("d-none").addClass("d-flex");
    $error.removeClass("d-flex").addClass("d-none");
    $svg.addClass("d-none");
  } else if (failedBlastPairs.length > 0) {
    var preview = failedBlastPairs
      .slice(0, 3)
      .map(function (p) {
        return p.query.phagename + " vs " + p.subject.phagename;
      })
      .join(", ");
    var extra =
      failedBlastPairs.length > 3
        ? " and " + (failedBlastPairs.length - 3) + " more"
        : "";
    $("#blast-error-text").text(
      failedBlastPairs.length +
        " pairwise alignment" +
        (failedBlastPairs.length === 1 ? "" : "s") +
        " failed (" +
        preview +
        extra +
        "). Please retry to view the map."
    );
    $queue.removeClass("d-flex").addClass("d-none");
    $error.removeClass("d-none").addClass("d-flex");
    $svg.addClass("d-none");
  } else {
    $queue.removeClass("d-flex").addClass("d-none");
    $error.removeClass("d-flex").addClass("d-none");
    $svg.removeClass("d-none");
  }
}

function pruneFailedBlastPairsForPhage(phagename) {
  if (!phagename) return;
  failedBlastPairs = failedBlastPairs.filter(function (p) {
    return p.query.phagename !== phagename && p.subject.phagename !== phagename;
  });
}

function pruneFailedBlastPair(queryName, subjectName) {
  failedBlastPairs = failedBlastPairs.filter(function (p) {
    return !(p.query.phagename === queryName && p.subject.phagename === subjectName);
  });
}

function viewMapTabClicked() {
}

function reSort() {
  body.selectAll("div.data").sort(function (a, b) {
    if ((a.favorite) && !(b.favorite)) {
      return 1;
    }
    else if (b.favorite && !(a.favorite)) {
      return -1;
    }
    if (a.cluster < b.cluster) {
      return -1;
    }
    else if (a.cluster > b.cluster) {
      return 1;
    }
    else if (+a.subcluster !== +b.subcluster) {
      return +a.subcluster - +b.subcluster;
    }
    else if (a.phagename < b.phagename) {
      return -1;
    }
    else { return 1; }
  })
    .transition().duration(500)
    .style("top", function (d, i) {
      return 60 + ((i * 30)) + "px";
    })
}

var colorsys = require('colorsys');
hspData = [];
var d3line2 = d3.line()
  .x(function (d) {
    return d.x;
  })
  .y(function (d, i) {
    return (d.y);
  })
  .curve(d3.curveLinearClosed);

function complement(a) {
  return { A: 'T', T: 'A', G: 'C', C: 'G' }[a];
}

function findElement(arg) {
  return (arg.query === this.query && arg.subject === this.subject);
}

Array.prototype.diff = function (a) {
  return this.filter(function (element, index, array) {
    return !(a.find(findElement, element));
  });
};

selectedGenomes = new Meteor.Collection(null);
alignedGenomes = new Meteor.Collection(null);

function update_hsps(hspData) {
  hspGroup = mapGroup.selectAll(".hspGroup")
    .data(hspData, function (d) {
      return d.queryName + "___" + d.subjectName;
    });

  // Synchronously and immediately remove exiting nodes
  // Do NOT add a transition here! Subsquent lines apply d3.selectAll(".hspGroup").transition()
  // which will accidentally cancel any scheduled removal transitions on exiting nodes.
  hspGroup.exit().remove();

  d3.selectAll(".hsp")
    .transition()
    .duration(1000)
    .style("opacity", function () {
      if (Session.get("showhspGroups") === true) {
        return 0.3;
      }
      else {
        return 0;
      }
    });

  var hspGroupEnter = hspGroup.enter().insert("g", ":first-child")
    .classed("hspGroup", true)
    .attr("id", function (d) {
      return "phage_" + d.queryName.replace(/\./g, '_dot_').replace(/ /g, '_space_') + "___phage_" + d.subjectName.replace(/\./g, '_dot_').replace(/ /g, '_space_');
    });

  hspGroup = hspGroupEnter.merge(hspGroup);

  hspGroupEnter.each(function (d) {
      let queryName = d.queryName;
      let subjectName = d.subjectName;
      queryName = queryName.replace(/\./g, '_dot_').replace(/ /g, '_space_');
      subjectName = subjectName.replace(/\./g, '_dot_').replace(/ /g, '_space_');
      var hsps = svgMap.selectAll("g#phage_" + queryName + "___phage_" + subjectName + ".hspGroup")
        .selectAll(".hsp")
        .data(function (d) {
          return d.genome_pair_hsps;
        });

      hsps.exit().remove();

      var hspsEnter = hsps.enter()
        .insert("svg:path", ":first-child")
        .classed("hsp", true);

      var hspsMerged = hspsEnter.merge(hsps);

      hspsEnter
        .style("opacity", 0)
        .transition()
        .duration(1200)
        .style("opacity", function () {
          if (Session.get("showhspGroups") === true) {
            return 0.3
          }
          else {
            return 0;
          }
        });

      // Existing HSPs will be updated by the transition at the start of update_hsps

      hspsMerged
        .on("mouseover", function (event, d) {
          d3.select(this).style("stroke", "black").style("stroke-width", "2");
          tooltip.html("e-value: " + d[0].evalue.toExponential(3) + "<br>" + d[0].identity + "/" + d[0].align_len + " (" + d3.format("0.000%")(d[0].identity / d[0].align_len) + ")");
          
          let x = event.pageX;
          let y = event.pageY + 50;
          
          // If we're on the right half of the screen, flip the tooltip to the left
          if (x > window.innerWidth / 2) {
            x -= 160; 
          }

          tooltip.style("left", x + "px")
            .style("top", y + "px")
            .style("opacity", 0)
            .transition()
            .duration(250)
            .style("opacity", 1);
          return tooltip.style("visibility", "visible");
        })
        .on("mousemove", function (event) {
          let x = event.pageX;
          let y = event.pageY + 20;
          
          if (x > window.innerWidth / 2) {
             x -= 160;
          }
          
          return tooltip.style("top", y + "px").style("left", x + "px");
        })
        .on("mouseout", function () {
          d3.select(this).style("stroke-width", 0);
          tooltip
            .style("opacity", 0);
          return tooltip.style("visibility", "hidden");
        })
        .style("stroke-width", 0)
        .attr("d", function (d) {
          return d3line2(d);
        })
        .style("fill", function (d) {
          var evalue = d[0].evalue.toString();

          var array1 = evalue.split('e');
          var exp = array1[array1.length - 1];
          exp = Math.abs(+exp);
          if (exp == 0.0) { hue = 1.0; }
          else {
            hue = exp / 200.0;
          }
          hue = Math.min(hue, 0.75);

          var hexcolor = colorsys.hsv_to_hex({ h: hue * 360, s: 100, v: 100 });
          return hexcolor;
        })
        .style("visibility", function () {
          if (Session.get("showhspGroups") === true) {
            return "visible";
          }
          else {
            return "hidden";
          }
        });
    });

  hspGroup
    .attr("transform", function (d) {
      let queryName = d.queryName;
      queryName = queryName.replace(/\./g, '_dot_').replace(/ /g, '_space_')

      const phageSelection = d3.select('g#phage_' + queryName);
      if (!phageSelection.empty()) {
        const phageData = phageSelection.datum();
        let y;
        if (phageData && typeof phageData.ypos !== 'undefined') {
          y = phageData.ypos + 30;
        } else {
          var t = getTranslate(phageSelection);
          y = t.translate[1] + 30;
        }
        return "translate(0," + y + ")";
      }
    });

  if (Session.get("showhspGroups") === true) {
    d3.selectAll(".hspGroup").transition().duration(1000).style("opacity", 1);
  }
  adjust_skew_all();
  adjust_map_height(); // Ensure height is correct after HSPs are updated
  $("#preloader").fadeOut(300).hide();

}
var phageArray = [];
var map_order = [];

function update_phages() {
  // Use selectedGenomes as the primary source of truth for the list of phages to draw
  // This ensures the map "frame" (names/scales) shows up instantly even if sequence is still loading
  const selectedList = selectedGenomes.find({}, { sort: { phagename: 1 } }).fetch();
  pnames = selectedList.map(function (obj) { return obj.phagename; });

  // Enrich the static metadata with sequence data if it has arrived in the Genomes collection
  phagedata = selectedList.map(p => {
    // Look up the full database record (which includes the sequence if genomesWithSeq subscription is ready)
    const dbRecord = Genomes.findOne({ phagename: p.phagename });
    const merged = dbRecord || p;

    merged.selector = merged.phagename.replace(/\./g, '_dot_').replace(/ /g, '_space_');
    
    // Fetch genes from Genes collection (will be empty until selected_genes/tRNAs subscribe ready)
    merged.genes = Genes.find({ genome: merged._id }).fetch().map(g => {
      // Map Genes fields to what the map code expects
      return {
        start: g.start,
        stop: g.stop,
        name: g.name,
        direction: (g.direction === "R" || g.direction === "Reverse" || g.direction === "reverse") ? "reverse" : "forward",
        phamName: g.phamName,
        translation: g.translation,
        geneID: g.geneID,
        phamColor: g.phamColor,
        domainCount: g.domainCount,
        tmDomainCount: g.tmDomainCount,
        genefunction: g.genefunction || g.Notes || g.function || g.product || ""
      };
    });
    return merged;
  });

  phage = mapGroup.selectAll(".phages")
    .data(phagedata, function (d) {
      return d.phagename;
    });
  phage.exit().remove();

  phagedata = phage.data();

  d3.selectAll(".functionLabel")
    .transition()
    .duration(d3.max([500, phagedata.length * 20]))
    .attr("opacity", function () {
      if (Session.get("showFunctionLabels") === true) {
        return 1;
      }
      else {
        return 0;
      }
    });

  d3.selectAll(".generect")

    .attr("fill", function (d, i) {
      if (Session.get("colorByPhamAbundance") === true) {
        phamSize = phamsObj[+d.phamName];

        scaledAbundance = phamSize / maxPham;
        return ("hsl(0.66,0%," + (1 - (scaledAbundance)) * 100 + "%)");

      }
      else if (Session.get("colorByPhams") === true) {
        return d.phamColor;
      }
      else if (Session.get("colorByConservedDomains") === true) {
        return (d.domainCount > 0) ? "orange" : "white"
      }
      else if (Session.get("colorByTMDomains") === true) {
        return (d.tmDomainCount > 0) ? "dodgerblue" : "white"
      }
    })
    .attr("opacity", function (d) {
      return "1";
    });

  d3.selectAll(".geneNameLabel")
    .style("fill", function (d) {
      if (Session.get("showphamabcolor") === true) {
        phamSize = phamsObj[+d.phamName];
        scaledAbundance = phamSize / maxPham;
        if (scaledAbundance > 0.5) {
          return "white";
        }
        return "black";
      }
    });

  d3.selectAll(".phamLabel")
    .transition()
    .duration(d3.max([500, phagedata.length * 20]))
    .attr("opacity", function () {
      if (Session.get("showPhamLabels") === true) {
        return 1;
      }
      else {
        return 0;
      }
    });

  $("#preloader").fadeOut(300).hide();

  adjust_map_height(false);

  newPhages = phage.enter().append("g")
    .attr("id", function (d, i) { return "phage_" + d.selector.replace(/\./g, '_dot_').replace(/ /g, '_space_'); })
    .classed("phages", true);

  adjust_map_width();
  svgMap.selectAll(".phages")
    .sort(function (a, b) {
      if (!a || !b) return 0;
      let aSelector = 'g#phage_' + a.selector.replace(/\./g, '_dot_').replace(/ /g, '_space_');
      let bSelector = 'g#phage_' + b.selector.replace(/\./g, '_dot_').replace(/ /g, '_space_');

      let aNode = d3.select(aSelector).node();
      let bNode = d3.select(bSelector).node();

      if (!aNode || !bNode) return 0;

      var ay = getTranslate(d3.select(aSelector)).translate[1];
      var by = getTranslate(d3.select(bSelector)).translate[1];

      // if both are old, sort by position (new genomes will be at position 0)
      if (ay > 0 && by > 0) {
        return ay - by;
      }

      // else if either or both are new, sort by cluster, then subcluster, then phagename
      else {
        if (a.cluster < b.cluster) {
          return -1;
        }
        else if (a.cluster > b.cluster) {
          return 1;
        }
        else if (+a.subcluster !== +b.subcluster) {
          return +a.subcluster - +b.subcluster;
        }
        else if (a.phagename < b.phagename) {
          return -1;
        }
        else { return 1; }
      }
    })

    .attr("transform", function (d, i) {
      if (!d || isTransitioning) return d3.select(this).attr("transform");
      let selector = 'g#phage_' + d.selector.replace(/\./g, '_dot_').replace(/ /g, '_space_');
      let node = d3.select(selector).node();
      if (!node) return "";

      d.ypos = (i * 300) + 150;
      return "translate(" + getTranslate(d3.select(selector)).translate[0]
        + "," + d.ypos + ")";
    });

  adjust_skew = function (event, genome) {
    if (!genome) return;

    var genomeSelection = d3.select(genome);
    if (!genomeSelection || !genomeSelection.node()) return;

    var t_genome = getTranslate(genomeSelection);
    if (typeof t_genome.translate[0] == "undefined") {
      genomeSelection.attr("transform", "translate(0," + t_genome.translate[1] + ")")
    }
    queryForThisSubjectName = null;
    subjectForThisQueryName = null;
    queryForThisSubjectX = null;
    subjectForThisQueryX = null;
    subjectForThisQuerySelection = null;
    queryForThisSubjectSelection = null;
    hspQueryPaths = null;
    hspSubjectPaths = null;

    hspGroupHeight = 270;
    // get the hspGroup whose subject is this genome
    hspGroupSubject = d3.selectAll(".hspGroup").filter(function (d) {
      // get only those .hspGroup that have the dragged subject
      return genome.id == "phage_" + d.subjectName.replace(/\./g, '_dot_').replace(/ /g, '_space_')
    });
    if (!hspGroupSubject.empty()) {
      hspSubjectPaths = hspGroupSubject.selectAll("path");

      // get the query of that subject (genome above this one)
      queryForThisSubjectName = hspGroupSubject.attr("id").split("___")[0].replace(/\./g, '_dot_').replace(/ /g, '_space_');
      queryForThisSubjectSelection = d3.select("g#" + queryForThisSubjectName);
      // get the offset of the genome above
      if (!queryForThisSubjectSelection.empty() && queryForThisSubjectSelection.node()) {
        queryForThisSubjectX = getTranslate(queryForThisSubjectSelection).translate[0];
      } else {
        queryForThisSubjectName = null;
      }
    }

    // get the hspGroup whose query is this genome
    hspGroupQuery = d3.selectAll(".hspGroup").filter(function (d) {
      // get only those .hspGroup that have the dragged query

      return genome.id == "phage_" + d.queryName.replace(/\./g, '_dot_').replace(/ /g, '_space_')
    });
    if (!hspGroupQuery.empty()) {
      hspQueryPaths = hspGroupQuery.selectAll("path");

      // get the subject of that query (genome below this one)
      subjectForThisQueryName = hspGroupQuery.attr("id").split("___")[1].replace(/\./g, '_dot_').replace(/ /g, '_space_');
      subjectForThisQuerySelection = d3.select("g#" + subjectForThisQueryName);
      if (!subjectForThisQuerySelection.empty() && subjectForThisQuerySelection.node()) {
        subjectForThisQueryX = getTranslate(subjectForThisQuerySelection).translate[0];
      } else {
        subjectForThisQueryName = null;
      }
    }
    if (event && event.x != undefined) {
      if ((event.x < svgMap.attr("x")) && event.x < 0) {
        // dragging this genome off the left end, keep this genome still and drag everything else to the right instead
        d3.select("#mapGroup")
          .attr("transform", function (d, i) {
            // move the genome along the x axis
            return "translate(" + -event.x + "," + 0 + ")";
          });
      }

      d3.select(genome)
        .attr("transform", function (d) {
          // move the genome along the x axis
          return "translate(" + event.x + "," + getTranslate(d3.select(genome)).translate[1] + ")";
        });
      adjust_map_width();
    }

    // if there is an hspGroup below this genome...
    var x = getTranslate(d3.select(genome)).translate[0];
    if (event && event.x != undefined) {
      var x = event.x;

    }
    if (subjectForThisQueryName != null) {
      hspQueryPaths.attr("transform", function (d) {
        var angle = Math.atan2(subjectForThisQueryX - x, hspGroupHeight) * (180 / Math.PI);
        return "skewX(" + angle + ")" + "translate(" + (x) + "," + 0 + ")";
      });
    }

    // if there is an hspGroup above this genome...
    if (queryForThisSubjectName != null) {
      hspSubjectPaths.attr("transform", function (d) {
        var angle = -Math.atan2(queryForThisSubjectX - x, hspGroupHeight) * (180 / Math.PI);
        return "skewX(" + angle + ")" + "translate(" + queryForThisSubjectX + "," + 0 + ")";
      })
    }
  }

  var drag = d3.drag()
    .subject(function (event, d) {
      var t = getTranslate(d3.select(this));
      return { x: t.translate[0], y: t.translate[1] };
    })

    .on("start", function (event, d) {
      dragging = this;
      if (!event.sourceEvent.shiftKey) {
        d3.selectAll(".hspGroup")
          .filter(function (h) {
            return h.queryName === d.phagename || h.subjectName === d.phagename;
          })
          .transition().duration(300)
          .style("opacity", 0);
      }
    })
    .on("drag", function (event, d) {
      d.ypos = getTranslate(d3.select(this)).translate[1];

      if (event.sourceEvent.shiftKey) {
        adjust_skew(event, dragging);
        adjust_map_width();
      }
      else {
        // vertical dragging
        d3.select(this)
          .attr("transform", function (d) {
            return "translate(" + getTranslate(d3.select(this)).translate[0] + "," + (event.y) + ")";
          });
      }
    })
    .on("end", function (event, d) {
      dragging = null;
      // Removed immediate update_phages() to prevent jumping/jitter
      // But ensure a stable height and width are set immediately
      adjust_map_height(false);
      adjust_map_width();
      
      if (event.sourceEvent.shiftKey) {
        adjust_skew_all();
      }

      else {
        d3.selectAll(".phages")
          .sort(function (a, b) {
            var ay = getTranslate(d3.select('g#phage_' + a.selector)).translate[1];
            var by = getTranslate(d3.select('g#phage_' + b.selector)).translate[1];
            return ay - by;
          })
          .transition().duration(1000)
          .attr("transform", function (d, i) {
            d.ypos = (i * 300) + 150;

            return "translate(" + getTranslate(d3.select(this)).translate[0] + "," + ((i * 300) + 150) + ")";
          })
          .on("start", function() { isTransitioning = true; })
          .on("end", function() { isTransitioning = false; });

        phagesdata = d3.selectAll(".phages").data();
        phagesdata.forEach((d, i) => { d.ypos = (i * 300) + 150; });
        var hspGroupData = d3.selectAll(".hspGroup").data();

        var genome_pairs = [];

        phagesdata.forEach(function (d, i) {
          var c = phagesdata[i - 1];
          if (c && d) {
            genome_pairs.push({ query: c.phagename, subject: d.phagename });
            if (c.genomelength && d.genomelength && alignedGenomes.find({ query: c.phagename, subject: d.phagename }).count() === 0) {
              blast(c, d);
            }
          }
        });

        tempAlign = alignedGenomes.find().fetch();
        tempAlign.diff(genome_pairs).forEach(function (v, i, a) {

          hspData = hspData.filter(function (e, j, b) {
            return !((e.queryName === v.query) && (e.subjectName === v.subject));
          });

          alignedGenomes.remove({ query: v.query, subject: v.subject });
          pruneFailedBlastPair(v.query, v.subject);
        });
        updateBlastBanners();
        
        // Update HSPs after genome transition finishes (1000ms + small buffer)
        setTimeout(update_hsps, 1100, hspData);
      }
    });

  phagedata = phage.data();

  // Add labels for new phage tracks
  newPhages.append("text")
    .classed("phagename", true)
    .attr("font-size", "24px")
    .attr("fill", "black")
    .style("text-anchor", "start")
    .attr("transform", "translate(0,-120)");

  // Update text content for all phage tracks (new and existing)
  phage.select("text.phagename")
    .text(function (d) {
      if (d.cluster === "" || d.cluster === "Singleton") {
        return d.phagename + " (Singleton)";
      }
      // Prioritize clusterSubcluster field; fallback to intelligent merge
      let label = d.clusterSubcluster;
      if (!label) {
        let sc = (d.subcluster || "").toString();
        let c = (d.cluster || "").toString();
        label = sc.startsWith(c) ? sc : c + sc;
      }
      return d.phagename + " (" + label + ")";
    })
    .attr("opacity", 1);

  newPhages.call(drag);

  newPhages.append("rect") // background for ruler
    .attr("x", 0)
    .attr("y", 0)
    .attr("width", function (d) {
      return d.genomelength / 10;
    })
    .attr("height", 30)
    .style("stroke-width", "2px")
    .style("fill", "white")
    .style("stroke", "black")
    .attr("stroke-opacity", 0)
    .transition().duration(1000)
    .attr("stroke-opacity", 1);

  var group = newPhages.selectAll(".thousandticks")
    .data(function (d, i) {
      ticks = [];
      genome_positions = d3.range(d.genomelength);
      genome_positions.forEach(function (currentValue, index, myArray) {
        if (currentValue % 1000 === 0) {
          ticks.push(currentValue);
        }
      });
      return ticks;
    }
    )
    .enter()
    .append("g")
  group.append("rect") // 1 kb ticks
    .style("fill", "black")
    .attr("x", function (d) {
      return d / 10;
    })
    .attr("y", 0)
    .attr("width", "1px")
    .attr("height", 30)
    .attr("opacity", 0)
    .transition().duration(1500)
    .attr("opacity", 1);

  group.append("text") // kbp label
    .attr("x", function (d) {
      return (d / 10) + 3;
    })
    .attr("y", 12)
    .attr("font-size", "14px")
    .attr("fill", "green")
    .style("text-anchor", "start")
    .text(function (d) {
      return d / 1000;
    })
    .attr("opacity", 0)
    .transition().duration(1500)
    .attr("opacity", 1);
  var group2 = newPhages.selectAll(".fivehundredticks")
    .data(function (d) {
      ticks = [];
      genome_positions = d3.range(d.genomelength);
      genome_positions.forEach(function (currentValue, index, myArray) {
        if (currentValue % 500 === 0 & currentValue % 1000 !== 0) {
          ticks.push(currentValue);
        }
      });
      return ticks;
    })
    .enter()
    .append("g");
  group2.append("rect") // 500 bp ticks
    .style("fill", "black")
    .attr("x", function (d) {
      return d / 10;
    })
    .attr("y", 0)
    .attr("width", "1px")
    .attr("height", 15)
    .attr("opacity", 0)
    .transition().duration(1500)
    .attr("opacity", 1);
  var group3 = newPhages.selectAll(".onehundredticks")
    .data(function (d) {
      ticks = [];
      genome_positions = d3.range(d.genomelength);
      genome_positions.forEach(function (currentValue, index, myArray) {
        if (currentValue % 100 === 0 & currentValue % 1000 !== 0 & currentValue % 500 !== 0) {
          ticks.push(currentValue);
        }
      });
      return ticks;
    })
    .enter()
    .append("g");
  group3.append("rect") // 100 bp ticks
    .style("fill", "black")
    .attr("x", function (d) {
      return d / 10;
    })
    .attr("y", 15)
    .attr("width", "1px")
    .attr("height", 15)
    .attr("opacity", 0)
    .transition().duration(1500)
    .attr("opacity", 1);

  tRNA_group_x = function (d) {
    return d3.min([d.Start, d.Stop]) / 10;
  };
  tRNA_group_y = function (d) {
    if (d.Orientation == "F") {
      if (d.Name % 2 === 0) {
        return -70;
      }
      else { return -30; }
    }
    else if (d.Orientation == "R") {
      if (d.Name % 2 === 0) {
        return 30;
      }
      else { return 70; }
    }
  }
  var allPhages = svgMap.selectAll(".phages");
  
  let tRNAGroupSelection = allPhages.selectAll(".tRNAGroup")
    .data(function (d) {
      return TRNAs.find({ PhageID: d.phageID }).fetch()
    }, d => d.GeneID);

  tRNAGroupSelection.exit().remove();

  let tRNAGroupEnter = tRNAGroupSelection.enter()
    .append("g").classed('tRNAGroup', true);

  let tRNAGroup = tRNAGroupEnter.merge(tRNAGroupSelection);

  tRNAGroupEnter.append("rect");
  tRNAGroupEnter.append("text").classed("tRNALabel", true);

  tRNAGroup.attr('transform', d => `translate(${tRNA_group_x(d)}, ${tRNA_group_y(d)})`)

  tRNAGroup.select("rect")
    .attr("height", 30)
    .attr("width", d => Math.abs(d.Stop - d.Start) / 10)
    .attr("fill", "gray")
    .attr("fill-opacity", 0.5)
    .style("stroke", "black").style("stroke-width", "1px")

  tRNAGroup.select("text.tRNALabel").text(d => d.AminoAcid)
    .attr("font-size", "9")
    .style("text-anchor", "middle").style("fill", "black")
    .attr("x", d => ((Math.abs(d.Stop - d.Start) / 2) / 10))
    .attr("y", -5);

  let geneSelection = allPhages.selectAll(".geneGroup")
    .data(function (d, i) { return d.genes || []; }, d => d.geneID);

  geneSelection.exit().remove();

  let geneEnter = geneSelection.enter()
    .append("g").classed('geneGroup', true);

  let gene = geneEnter.merge(geneSelection);

  geneEnter.append("rect").classed("generect", true);
  geneEnter.append("text").classed("geneNameLabel", true);
  geneEnter.append("text").classed("functionLabel", true);
  geneEnter.append("text").classed("phamLabel", true);

  gene_group_x = function (d) {
    return d3.min([d.start, d.stop]) / 10;
  };
  gene_group_y = function (d) {
    if (d.direction == "forward") {
      if (d.name % 2 === 0) {
        return -70;
      }
      else { return -30; }
    }
    else if (d.direction == "reverse") {
      if (d.name % 2 === 0) {
        return 30;
      }
      else { return 70; }
    }
  };

  gene
    .attr("transform", function (d) { return "translate(" + gene_group_x(d) + "," + gene_group_y(d) + ")" });

  geneEnter.select("rect.generect")
    .attr("width", 0)
    .transition()
    .duration(1600)
    .attr("width", function (d) { return Math.abs(d.stop - d.start) / 10; });

  gene.select("rect.generect")
    .on("click", function (event, d) {
      var selectedGeneColorRect = d3.select(this);
      var dataset = Session.get("currentDataset");
      // Initialize the dialog to empty strings and arrays, rather than showing old data while waiting for new
      selectedDomains = [];
      Session.set("selectedDomains", selectedDomains);
      selectedTMDomains = [];
      Session.set("selectedTMDomains", selectedTMDomains);
      selectedClusterMembers = [];
      Session.set('selectedClusterMembers', selectedClusterMembers);
      Session.set('selectedGeneNotes', "");
      Session.set('selectedGene', "");
      Session.set('selectedProtein', "");
      Session.set('selectedPham', d.phamName);
      Session.set("selectedGeneTitle", "");

      nodedata = d3.select(this).node().parentNode.parentNode.__data__;
      Session.set("selectedGeneTitle", nodedata.phagename + " gene " + d.name + " (" + d.start + " - " + d.stop + " )" + " | pham " + d.phamName);

      var phamWidth = 600;
      var phamHeight = 40;
      var phamAALength = Math.abs(d.stop - d.start) / 3.0;

      d3.select("#svgDomain")
        .attr("width", "100%")
        .attr("height", 100)
        .attr("viewBox", "0 0 650 100")
        .attr("preserveAspectRatio", "xMidYMid meet")
        .style("display", "block")
        .style("margin", "0 auto")
        .selectAll("*").remove();

      d3.select("#svgDomain")
        .append("g")
        .attr("class", "domainVis")
        .attr("transform", "translate(25, 25)")
        .append("rect") // 'gene' rect
        .attr("height", 50)
        .attr("width", 600)
        .attr("fill", d.phamColor)
        .attr("stroke", "black")
        .attr("stroke-width", 2);

      Meteor.call("get_domains_by_gene", d.geneID, dataset, function (error, selectedDomains) {
        Session.set('selectedDomains', selectedDomains);

        function numOfDomains() { return selectedDomains.length; }
        var numberOfDomains = numOfDomains();

        d3.select("#svgDomain .domainVis")
          .selectAll(".domainRects")
          .data(selectedDomains)
          .enter()
          .append("rect") // 'domain' rect
          .attr("height", 40)
          .attr("width", function (d) { return (Math.abs(d.query_end - d.query_start) / phamAALength) * 600; })
          .attr("fill", "#ffbd88")
          .attr("stroke", "black")
          .attr("stroke-width", 1)
          .attr("transform", function (d, i) { return "translate(" + (((d.query_start - 1) / phamAALength) * 600) + "," + 5 + ")"; })
          .on("mouseover", function (event, d) {
            d3.select(this).style("stroke", "black").style("stroke-width", "2");
            d3.select("#heading-" + d.domainname + " button").style("font-weight", "bold");
          })
          .on("mouseout", function (event, d) {
            d3.select(this).style("stroke", "black").style("stroke-width", "1");
            d3.select("#heading-" + d.domainname + " button").style("font-weight", "normal");
          })
          .on("click", function (event, d) {
            const collapseEl = document.getElementById("collapse-" + d.domainname);
            if (collapseEl && typeof bootstrap !== 'undefined') {
              bootstrap.Collapse.getOrCreateInstance(collapseEl).toggle();
            }
          });
      });

      // TM Domains
      d3.select("#svgTMDomain")
        .attr("width", "100%")
        .attr("height", 100)
        .attr("viewBox", "0 0 650 100")
        .attr("preserveAspectRatio", "xMidYMid meet")
        .style("display", "block")
        .style("margin", "0 auto")
        .selectAll("*").remove();

      d3.select("#svgTMDomain")
        .append("g")
        .attr("class", "domainVis")
        .attr("transform", "translate(25, 25)")
        .append("rect") // 'gene' rect
        .attr("height", 50)
        .attr("width", 600)
        .attr("fill", d.phamColor)
        .attr("stroke", "black")
        .attr("stroke-width", 2);
      Meteor.call("get_tm_domains_by_gene", d.geneID, dataset, function (error, selectedTMDomains) {
        Session.set('selectedTMDomains', selectedTMDomains);

        function numOfTMDomains() { return selectedTMDomains.length; }
        var numberOfTMDomains = numOfTMDomains();

        d3.select("#svgTMDomain .domainVis")
          .selectAll(".TMdomainRects")
          .data(selectedTMDomains)
          .enter()
          .append("rect") // 'domain' rect
          .attr("height", 40)
          .attr("width", function (d) { return (Math.abs(d.query_end - d.query_start) / phamAALength) * 600; })
          .attr("fill", "dodgerblue")
          .attr("stroke", "black")
          .attr("stroke-width", 1)
          .attr("transform", function (d, i) { return "translate(" + (((d.query_start - 1) / phamAALength) * 600) + "," + 5 + ")"; })
          .on("mouseover", function (event, d) {
            d3.select(this).style("stroke", "black").style("stroke-width", "2");
            d3.select("#heading-tm-" + d._id._str + " button").style("font-weight", "bold");
          })
          .on("mouseout", function (event, d) {
            d3.select(this).style("stroke", "black").style("stroke-width", "1");
            d3.select("#heading-tm-" + d._id._str + " button").style("font-weight", "normal");
          })
          .on("click", function (event, d) {
            const collapseEl = document.getElementById("collapse-tm-" + d._id._str);
            if (collapseEl && typeof bootstrap !== 'undefined') {
              bootstrap.Collapse.getOrCreateInstance(collapseEl).toggle();
            }
          });
      });

      // End TM Domains

      Meteor.call("get_clusters_by_pham", Session.get('currentDataset'), d.phamName, function (error, selectedClusterMembers) {
        Session.set('selectedClusterMembers', selectedClusterMembers);
        uniqueClusters = _.uniq(selectedClusterMembers);
        Session.set('selectedClusters', uniqueClusters);
      });
      Meteor.subscribe('proteinSeq', nodedata.phagename, {
        onReady: function () {
          Session.set('selectedProtein', ">" + nodedata.phagename + " gp" + d.name + "\n" + d.translation);
        }
      });

      const geneHeader = ">" + nodedata.phagename + " gene " + d.name + "\n";
      Session.set('selectedGeneNotes', d.genefunction);
      Session.set('selectedGene', geneHeader + "[Loading sequence...]");

      Meteor.call('getGeneSequence', Session.get('currentDataset'), nodedata.phagename, d.start, d.stop, d.direction, function (error, seq) {
        const currentGene = Session.get('selectedGene');
        if (currentGene && currentGene.startsWith(geneHeader)) {
          if (!error && seq) {
            Session.set('selectedGene', geneHeader + seq);
          } else {
            Session.set('selectedGene', geneHeader + "[Sequence unavailable]");
          }
        }
      });

      var onModalClose = function () {
        svgMap.selectAll(".geneGroup").transition().style("opacity", 1);
        if (selectedGeneColorRect) {
          selectedGeneColorRect.attr("stroke-width", "1");
          selectedGeneColorRect.attr("stroke", "white");
        }
      }
      
      if (typeof bootstrap !== 'undefined') {
        const modalEl = document.getElementById('geneData');
        if (modalEl) {
          const modalObj = bootstrap.Modal.getOrCreateInstance(modalEl);
          
          // Remove old listener to prevent duplicates
          modalEl.removeEventListener('hidden.bs.modal', onModalClose);
          modalEl.addEventListener('hidden.bs.modal', onModalClose, { once: true });
          
          modalObj.show();
        }
      }

    })
    .attr("height", function (d) { return 30; })
    .style("stroke", "black").style("stroke-width", "1px")
    .attr("id", function (d) {
      return d.geneID
    })

    .style("stroke-width", "1px")
    .attr("fill", function (d) {
      if (Session.get("colorByPhams") === true) {
        return d.phamColor
      }
      else if (Session.get("colorByPhamAbundance") === true) {
        phamSize = phamsObj[+d.phamName];

        scaledAbundance = phamSize / maxPham;
        return ("hsl(0.66,0%," + (1 - (scaledAbundance)) * 100 + "%)");

      }
      else if (Session.get("colorByConservedDomains") === true) {
        return (d.domainCount > 0) ? "orange" : "white"
      }
      else if (Session.get("colorByTMDomains") === true) {
        return (d.tmDomainCount > 0) ? "dodgerblue" : "white"
      }
    })
    .attr("width", function (d) { return Math.abs(d.stop - d.start) / 10; });

  gene.select("text.geneNameLabel")
    .attr("x", function (d) { return (Math.abs(d.stop - d.start) / 2) / 10; })
    .attr("y", function (d) {
      if (d.direction == "forward") {
        if (d.name % 2 === 0) { // forward and even
          return 20;
        }
        else { return 20; } // forward and odd
      }
      else if (d.direction == "reverse") {
        if (d.name % 2 === 0) { // reverse and even
          return 20;
        }
        else { return 20; } //reverse and odd
      }
    })
    .style("text-anchor", "middle").style("fill", "black")
    .text(function (d) { return d.name })

    .attr("opacity", 1);

  gene.select("text.functionLabel")
    .attr("x", function (d) { return (Math.abs(d.stop - d.start) / 2) / 10; })
    .attr("y", function (d) {
      if (d.direction == "forward") {
        if (Math.abs(d.stop - d.start) < 500) {
          return -65;
        }
        else { return -45; }
      }
      else if (d.direction == "reverse") {
        if (Math.abs(d.stop - d.start) < 500) {
          return 125;
        }
        else { return 85; }
      }
    })
    .style("text-anchor", "middle").style("fill", "black")
    .attr("font-size", "11px")
    .text(function (d) { return d.genefunction; })

    .attr("opacity", function (d) {
      if (Session.get("showFunctionLabels") === true) { return 1; }
      else { return 0; }
    });

  gene.select("text.phamLabel")
    .style("fill", "black")
    .attr("font-size", "9")
    .attr("x", function (d) { return (Math.abs(d.stop - d.start) / 2) / 10; })
    .attr("y", function (d) {
      if (d.direction == "forward") {
        if (d.name % 2 === 0) { // forward and even
          return -10;
        }
        else { return -10; } // forward and odd
      }
      else if (d.direction == "reverse") {
        if (d.name % 2 === 0) { // reverse and even
          return 50;
        }
        else { return 50; } //reverse and odd
      }
    })
    .attr("text-anchor", function (d) {
      if (Math.abs(d.stop - d.start) < 500 && d.direction === "forward") {
        return "start";
      }
      else if (Math.abs(d.stop - d.start) < 500 && d.direction === "reverse") {
        return "end";
      }
      else {
        return "middle";
      }
    })
    .attr("transform", function (d) {
      if (Math.abs(d.stop - d.start) < 500 && d.direction === "forward") {
        return "rotate(-90," + (3 + (Math.abs(d.stop - d.start)) / 2 / 10) + ",-10)";
      }
      else if (Math.abs(d.stop - d.start) < 500 && d.direction === "reverse") {
        return "rotate(-90," + (2.75 + Math.abs(d.stop - d.start) / 2 / 10) + ",50)";
      }
      else {
        return "rotate(0)";
      }
    })

    .text(function (d) {
      phamSize = phamsObj ? phamsObj[+d.phamName] : undefined;
      return d.phamName + (phamSize !== undefined ? " (" + phamSize + ")" : "");
    })
    .attr("opacity", function (d) {
      if (Session.get("showPhamLabels") === true) { return 1; }
      else { return 0; }
    });

  phage.exit().remove();


  phagesdata = svgMap.selectAll(".phages").data();
  phagesdata.forEach((d, i) => { d.ypos = (i * 300) + 150; });
  var hspGroupData = svgMap.selectAll(".hspGroup").data();

  var genome_pairs = [];
  phagesdata.forEach(function (d, i) {
    var c = phagesdata[i - 1];
    if (c && d) {
      genome_pairs.push({ query: c.phagename, subject: d.phagename });
      if (c.genomelength && d.genomelength && alignedGenomes.find({ query: c.phagename, subject: d.phagename }).count() === 0) {
        blast(c, d);
      }
      else {
      }
    }

  });

  tempAlign = alignedGenomes.find().fetch();
  tempAlign.diff(genome_pairs).forEach(function (v, i, a) {

    hspData = hspData.filter(function (e, j, b) {
      return !((e.queryName === v.query) && (e.subjectName === v.subject));
    });

    alignedGenomes.remove({ query: v.query, subject: v.subject });
    pruneFailedBlastPair(v.query, v.subject);
  });
  updateBlastBanners();

  // Calculate the actual bounding box of all rendered SVG elements and adjust canvas height
  // This perfectly prevents rotated gene labels from being clipped at the bottom of the map
  setTimeout(function() {
    // Set the stable floor immediately
    adjust_map_height(false);
    if (!isTransitioning) {
        update_hsps(hspData);
    }
    // Defer the expensive and potentially unstable getBBox call until after transitions
    setTimeout(() => adjust_map_height(true), 1700);
  }, 0);
}

Template.phages.onCreated(function () {
  Session.set("clusters", []);
  Session.set("clustersExpanded", false);
  Session.set("showFunctionLabels", true);
  Session.set("showPhamLabels", true);
  Session.set("showhspGroups", true);
  Session.set("colorByPhamAbundance", false);
  Session.set("colorByConservedDomains", false)
  Session.set("colorByTMDomains", false)
  Session.set("colorByPhams", true)
  // Centralized currentDataset initialization was moved to layout.js to prevent "Actino_Draft" silent overwrites

  Meteor.call('getlargestphamsize', function (error, result) {
    if (typeof error !== 'undefined') {
    }
    else {
      maxPham = result;
    }
  });

  let lastDataset = null;
  Tracker.autorun(() => {
    const dataset = Session.get("currentDataset");
    if (!dataset || dataset === lastDataset) return; // Only fire on actual dataset change
    lastDataset = dataset;

    // Clear local collections when dataset changes to prevent stale data
    genomesWithSeqHandlers.forEach(h => h.stop());
    genomesWithSeqHandlers = [];
    selectedGenomes.remove({});
    alignedGenomes.remove({});
    failedBlastPairs = [];
    updateBlastBanners();
    hspData = [];
    if (typeof mapGroup !== 'undefined') {
      if (typeof update_phages === 'function') update_phages();
      if (typeof update_hsps === 'function') update_hsps([]);
    }

    Meteor.call('getclusters', dataset, function (error, result) {
      if (typeof error !== 'undefined') {
        console.error('Error getting clusters:', error);
      } else {
        Session.set('clusters', result);
      }
    });

    Meteor.call('getphams', dataset, function (error, result) {
      if (typeof error !== 'undefined') {
        console.error('Error getting phams:', error);
        alert('error getting phams:', error)
      } else {
        Session.set('phamsObj', result);
        phamsObj = result;
      }
    });
  });


});

var tooltip = d3.select("body")
  .append("div")
  .style("z-index", "10")
  .style("visibility", "hidden")
  .style("background", "lightcyan")
  .style("width", "150px")
  .style("height", "50px")
  .style("text-align", "center")
  .style("position", "absolute")
  .style("padding", "2px")
  .style("font-family", "Arial")
  .style("border-radius", "8px");

//in rendered callback

blast = function (q, d) {
  blastAlignmentsOutstanding = blastAlignmentsOutstanding + 1;

  var query = q;
  var subject = d;
  pruneFailedBlastPair(query.phagename, subject.phagename);
  alignedGenomes.update({ "query": query.phagename, "subject": subject.phagename }, { "query": query.phagename, "subject": subject.phagename }, { upsert: true });
  updateBlastBanners();

  if (!query.phageID || !subject.phageID) {
    console.error("BLAST error: missing phageID for " + query.phagename + " or " + subject.phagename);
    blastAlignmentsOutstanding = blastAlignmentsOutstanding - 1;
    // Keep pair in alignedGenomes to prevent automatic retry loops in update_phages()
    if (alignedGenomes.find({ query: query.phagename, subject: subject.phagename }).count() > 0) {
      failedBlastPairs.push({ query: query, subject: subject, error: "Missing phageID" });
    }
    updateBlastBanners();
    if (blastAlignmentsOutstanding === 0) {
      window.requestAnimationFrame(function () {
        $(".restoring-your-work-toast").fadeOut();
        setTimeout(function() { update_hsps(hspData); }, 0);
      });
    }
    return;
  }

  console.log("Attempting BLAST alignment between " + query.phagename + " and " + subject.phagename);

  Meteor.call('getBlastAlignments', query.phageID, subject.phageID, Session.get('currentDataset'), function (error, data) {
    blastAlignmentsOutstanding = blastAlignmentsOutstanding - 1;
    if (error) {
      console.error("BLAST failure for " + query.phagename + " vs " + subject.phagename + ":", error);
      // Keep pair in alignedGenomes to prevent automatic retry loops in update_phages();
      // record it in failedBlastPairs so the map stays hidden until retried.
      if (alignedGenomes.find({ query: query.phagename, subject: subject.phagename }).count() > 0) {
        var errMsg = error.reason || error.message || String(error);
        failedBlastPairs.push({ query: query, subject: subject, error: errMsg });
        if (typeof M !== 'undefined' && typeof M.toast === 'function') {
          M.toast({
            html: 'BLAST alignment failed for ' + query.phagename + ' vs ' + subject.phagename + ': ' + errMsg,
            classes: 'red'
          });
        }
      }
      updateBlastBanners();
      if (blastAlignmentsOutstanding === 0) {
        window.requestAnimationFrame(function () {
          $(".restoring-your-work-toast").fadeOut();
          setTimeout(function() { update_hsps(hspData); }, 0);
        });
      }
    } else {
      updateBlastBanners();
      drawBlastAlignments(blastAlignmentsOutstanding, data, query, subject);
      if (blastAlignmentsOutstanding === 0 && failedBlastPairs.length === 0) {
        $(".restoring-your-work-toast").fadeOut();
      }
    }
  });
};

drawBlastAlignments = function (blastAlignmentsOutstanding, json, query, subject) {

  var parseBlastResult = function (query, subject, alignmentsArray) {
    var queryName = query && query.phagename ? query.phagename : "";
    var subjectName = subject && subject.phagename ? subject.phagename : "";

    if (queryName === "" || subjectName === "") { return; }

    // If the user deselected either genome while the BLAST alignment was fetching,
    // abort adding the stale alignment data to the map.
    if (alignedGenomes.find({ query: queryName, subject: subjectName }).count() === 0) {
      return;
    }

    var genome_pair_hsps = [];
    if (Array.isArray(alignmentsArray)) {
      alignmentsArray.forEach(function (value, index, myArray) {
        var isFlipped = (value.queryPhageID === subject.phageID) || (value.queryPhageID === subjectName);
        
        var qStart = isFlipped ? value.targetStart : value.queryStart;
        var qEnd = isFlipped ? value.targetEnd : value.queryEnd;
        var tStart = isFlipped ? value.queryStart : value.targetStart;
        var tEnd = isFlipped ? value.queryEnd : value.targetEnd;

        var hspCoordinates = Array();
        hspCoordinates.push({ x: qStart / 10, y: 0, evalue: value.eValue, identity: value.identity, align_len: value.alignLen });
        hspCoordinates.push({ x: qEnd / 10, y: 0 });
        hspCoordinates.push({ x: tEnd / 10, y: 270 });
        hspCoordinates.push({ x: tStart / 10, y: 270 });
        genome_pair_hsps.push(hspCoordinates);
      });
      genome_pair_hsps.sort(function (a, b) {
        return a[0].align_len - b[0].align_len;
      });
    }
    hspData.push({ queryName: queryName, subjectName: subjectName, genome_pair_hsps: genome_pair_hsps });
  };

  parseBlastResult(query, subject, json);

      // If we are currently transitioning genomes, don't trigger an HSP update yet
      // The on("end") handler will trigger it at the right time.
      if (!isTransitioning) {
        setTimeout(() => update_hsps(hspData), 0);
      }
  else {

    i = 0;
    animate();
    function animate() {
      i == 0 && requestAnimationFrame(animate);
      i++;
    }
  }
};

Template.phages.onDestroyed(function () {
  Session.set('expandAllClusters', false);
});

Template.phages.onRendered(function () {

  Tracker.autorun(function () {
    Meteor.subscribe('genomes', Session.get("currentDataset"))
  })
  $("#preloader").fadeOut(300).hide();
  $(document).ready(function () {
    // Bootstrap natively handles modals, tabs, and collapses via data attributes.
    // Watch for data loading to update button state
    Tracker.autorun(function () {
      Session.get('clusters'); // Dependency
      Tracker.afterFlush(function () {
        updateCollapsibleState();
      });
    });

    // Listen to Bootstrap collapse events to update state
    $('#cluster-list').on('shown.bs.collapse hidden.bs.collapse', function () {
      updateCollapsibleState();
    });
    $(document).on("keydown", function (event) {
      if (event.which === 16) {
        d3.selectAll(".phagename").classed("horizontalAlign", true);
      }
    });
    $(document).on("keyup", function (event) {
      if (event.which === 16) {
        d3.selectAll(".phagename").classed("horizontalAlign", false);
      }
    });
  });
  //Renamed svg to svgMap to distinguish genome map svg canvas from other canvases

  svgMap = d3.select("#svg-genome-map");
  svgMap.attr("border", "50px")
    .attr("overflow", "visible");

  mapGroup = svgMap.append("g").attr("id", "mapGroup");

  // Access Domain Visual SVG canvas and add to it
  svgDomain = d3.select("#svgDomain");
  svgDomain.attr("display", "block")
    .attr("margin", "auto")
    .attr("viewBox", "0 0 650 100")
    .attr("preserveAspectRatio", "xMinYMin meet");

  svgTMDomain = d3.select("#svgTMDomain");
  svgTMDomain.attr("display", "block")
    .attr("margin", "auto")
    .attr("viewBox", "0 0 650 100")
    .attr("preserveAspectRatio", "xMinYMin meet");

  Tracker.autorun(function () {
    Session.get('phamsObj'); // Dependency to trigger redraw when phams load
    update_phages();
    update_hsps(hspData);

  });
  document.getElementById("viewMapTab").addEventListener("click", viewMapTabClicked, false);

  const genomeMapContainer = document.getElementById("genome-map");
  if (genomeMapContainer) {
    genomeMapContainer.addEventListener('scroll', function (e) {
      last_known_scroll_position = e.target.scrollLeft;

      if (!ticking) {
        window.requestAnimationFrame(function () {
          updateStickyLabels(last_known_scroll_position);
          ticking = false;
        });
        ticking = true;
      }
    });
  }
});

Template.cluster.onRendered(function () {
  // Bootstrap collapse is handled via data attributes

  $('li').find('.dont-collapse').unbind('click.collapse');
  $('li').find('.dont-collapse').on('click.collapse', function (e) {
    e.stopPropagation();
    $(e.target).trigger('favorites-click');
  });
});

updateCollapsibleState = function () {
  var total = $('#cluster-list .accordion-item').length;
  var active = $('#cluster-list .accordion-collapse.show').length;
  Session.set('anyClustersOpen', active > 0);
  Session.set('anyClustersClosed', active < total);
};



Template.phages.helpers({
  clusters: function () {
    return Session.get('clusters');
  },
  domainQuery: function () { return "https://www.ncbi.nlm.nih.gov/Structure/cdd/cddsrv.cgi?uid=" },
  selectedDomains: function () { return Session.get('selectedDomains') },
  selectedTMDomains: function () {
    return Session.get('selectedTMDomains')?.map(d => {
      d.id = "tm-domain-" + d._id._str
      d.DomainID = +d.DomainID
      return d
    })
      .sort((a, b) => a.DomainID - b.DomainID)
  },

  geneTranslation: function () { return Session.get('geneTranslation'); },
  phamAbundanceFD: function () { return Session.get('phamAbundanceFD'); },
  selectedGenomes: selectedGenomes,
  selectedGeneTitle: function () { return Session.get('selectedGeneTitle') },
  selectedPham: function () { return Session.get('selectedPham'); },
  selectedGene: function () { return Session.get('selectedGene'); },
  selectedGeneNotes: function () { return Session.get('selectedGeneNotes'); },
  selectedProtein: function () { return Session.get('selectedProtein'); },
  selectedClusters: function () { return Session.get('selectedClusters'); },
  schemaVersionMin11: function () {
    let dataset = Datasets.findOne({ name: Session.get('currentDataset') })
    return dataset && dataset["schema version"] >= 11;
  },
  genomes_are_selected: function () {
    return selectedGenomes.find({}).fetch().length > 0;
  },
  clusters_expanded: function () {
    return Session.get("clustersExpanded");
  },
  any_clusters_open: function () {
    return Session.get("anyClustersOpen");
  },
  any_clusters_closed: function () {
    return Session.get("anyClustersClosed");
  },
  class_if_clusters_open: function () {
    return Session.get("anyClustersOpen") ? "" : "hide";
  },
  class_if_clusters_closed: function () {
    return Session.get("anyClustersClosed") ? "" : "hide";
  },
  class_if_genomes_selected: function () {
    return selectedGenomes.find().count() > 0 ? "" : "hide";
  },
});

let session_tRNAsHandler = false;

Template.phages.events({
  "change .clusterCheckbox": function (event, template) {
    let clusterAttr = event.target.getAttribute("data-cluster");
    let sc = event.target.getAttribute("data-subcluster");
    if (sc !== "" && !isNaN(Number(sc))) {
      sc = Number(sc);
    }

    $("#preloader").show(function () {
      let clusterPhages = [];
      const clusters = Session.get('clusters');
      if (clusters) {
        const found = clusters.find(c => c.cluster === clusterAttr && c.subcluster === sc);
        if (found) clusterPhages = found.phages;
      }

      const dataset = Session.get('currentDataset');
      const clusterPhageNames = clusterPhages.map(function (obj) { return obj.phagename });

      if (event.target.checked) {
        // 1. Update local state INSTANTLY for immediate UI feedback
        clusterPhages.forEach(p => {
          selectedGenomes.upsert({ phagename: p.phagename }, {
            _id: p._id,
            phageID: p.phageID,
            phagename: p.phagename,
            genomelength: p.genomelength,
            cluster: p.cluster,
            subcluster: p.subcluster
          });
        });

        // 2. Trigger redraw for the "frame"
        update_phages();

        // 3. Start high-bandwidth sequence subscriptions in parallel
        const handler = Meteor.subscribe("genomesWithSeq", dataset, clusterPhageNames, {
          onReady: function () {
            update_phages(); // Redraw on sequence arrival
          }
        });
        genomesWithSeqHandlers.push(handler);

        // 4. Update tRNA/Gene support
        const selectedPhageNames = selectedGenomes.find({}, { phagename: 1 }).fetch().map(d => d.phagename)
        const new_session_tRNAsHandler = Meteor.subscribe("selected_tRNAs", dataset, selectedPhageNames, {
          onReady: () => update_phages()
        });

        if (session_tRNAsHandler) {
          session_tRNAsHandler.stop()
        }
        session_tRNAsHandler = new_session_tRNAsHandler;
      }
      else {
        // Cluster Unchecked: Immediate local removal
        clusterPhageNames.forEach(function (phagename) {
          hspData = hspData.filter(function (e, i, a) {
            return !((e.queryName === phagename) || (e.subjectName === phagename));
          });
          selectedGenomes.remove({ phagename: phagename });
          alignedGenomes.remove({ query: phagename });
          alignedGenomes.remove({ subject: phagename });
          pruneFailedBlastPairsForPhage(phagename);
        });
        updateBlastBanners();

        window.requestAnimationFrame(function () {
          update_hsps(hspData);
        });

        const selectedPhageNames = selectedGenomes.find({}, { phagename: 1 }).fetch().map(d => d.phagename)
        const new_session_tRNAsHandler = Meteor.subscribe("selected_tRNAs", dataset, selectedPhageNames, {
          onReady: () => update_phages()
        });

        if (session_tRNAsHandler) {
          session_tRNAsHandler.stop()
        }
        session_tRNAsHandler = new_session_tRNAsHandler;
        update_phages();
      }
    });
  },
  "change .phageCheckbox": function (event, template) {
    $("#preloader").show(function () {
      const phagename = event.target.id;
      const dataset = Session.get('currentDataset');

      if (event.target.checked) {
        let p;
        const clusters = Session.get('clusters');
        if (clusters) {
          for (const c of clusters) {
            p = c.phages.find(ph => ph.phagename === phagename);
            if (p) break;
          }
        }

        if (p) {
          // 1. Instant local update
          selectedGenomes.upsert({ phagename: p.phagename }, {
            _id: p._id,
            phageID: p.phageID,
            phagename: p.phagename,
            genomelength: p.genomelength,
            cluster: p.cluster,
            subcluster: p.subcluster
          });
          update_phages();

          // 2. Fetch sequence in background
          const handler = Meteor.subscribe("genomesWithSeq", dataset, [phagename], {
            onReady: function () {
              update_phages();
            }
          });
          genomesWithSeqHandlers.push(handler);

          // 3. Support data
          const selectedPhageNames = selectedGenomes.find({}, { phagename: 1 }).fetch().map(d => d.phagename)
          const new_session_tRNAsHandler = Meteor.subscribe("selected_tRNAs", dataset, selectedPhageNames, {
            onReady: () => {
              update_phages()
              update_hsps(hspData)
            }
          });

          if (session_tRNAsHandler) {
            session_tRNAsHandler.stop()
          }
          session_tRNAsHandler = new_session_tRNAsHandler;
        }
      }
      else {
        // ... (uncheck logic)
        hspData = hspData.filter(function (e, i, a) {
          return !((e.queryName === phagename) || (e.subjectName === phagename));
        });
        window.requestAnimationFrame(function () {
          update_hsps(hspData);
        });
        selectedGenomes.remove({ "phagename": phagename });
        alignedGenomes.remove({ query: phagename });
        alignedGenomes.remove({ subject: phagename });
        pruneFailedBlastPairsForPhage(phagename);
        updateBlastBanners();
        
        const selectedPhageNames = selectedGenomes.find({}, { phagename: 1 }).fetch().map(d => d.phagename)
        const new_session_tRNAsHandler = Meteor.subscribe("selected_tRNAs", dataset, selectedPhageNames, {
          onReady: () => {
            update_phages()
            update_hsps(hspData)
          }
        });

        if (session_tRNAsHandler) {
          session_tRNAsHandler.stop()
        }
        session_tRNAsHandler = new_session_tRNAsHandler;
        update_phages();
      }
    });
  },

  "favorites-click": function (event, template) {
    // Deprecated favorites system. UI logic preserved for feedback but persistence removed.
    var fav = d3.select("#" + event.target.id);
    if (!fav.classed("favorite")) {
      fav.classed("favorite", true);
      fav.classed("yellow-text", true);
      fav.classed("grey-text", false);
    }
    else {
      fav.classed("favorite", false);
      fav.classed("yellow-text", false);
      fav.classed("grey-text", true);
    }
  },

  "click .downloadGenomeMap": function (event, template) {
    d3.selectAll('text.phagename').attr('transform', function () {
      return 'translate(' + 0 + ', -120)';
    });

    $("svg").attr({ version: '1.1', xmlns: "http://www.w3.org/2000/svg" });
    var svgData = $("#svg-genome-map")[0].outerHTML;
    var svgBlob = new Blob([svgData], { type: "image/svg+xml;charset=utf-8" });
    var svgUrl = URL.createObjectURL(svgBlob);
    var downloadLink = document.createElement("a");
    downloadLink.href = svgUrl;
    downloadLink.download = "phamerator_map.svg";
    document.body.appendChild(downloadLink);
    downloadLink.click();
    document.body.removeChild(downloadLink);
  },

  "click .mapSettings": function (event, template) {
    event.preventDefault();
    if (typeof bootstrap !== 'undefined') {
      const mapSettingsEl = document.getElementById('mapSettings');
      if (mapSettingsEl) {
        bootstrap.Modal.getOrCreateInstance(mapSettingsEl).show();
      }
    }
  },

  "change #functionLabelsSwitch": function (event, template) {
    event.preventDefault();
    setTimeout(function () { Session.set("showFunctionLabels", event.target.checked) }, 200);
  },

  "change #phamLabelsSwitch": function (event, template) {
    event.preventDefault();
    setTimeout(function () { Session.set("showPhamLabels", event.target.checked) }, 200);
  },
  "change #phamAbundanceRadioButton": function (event, template) {
    event.preventDefault();
    setTimeout(function () {
      Session.set("colorByConservedDomains", false);
      Session.set("colorByTMDomains", false);
      Session.set("colorByPhams", false);
      Session.set("colorByPhamAbundance", true);
    }, 200);
  },
  "change #conservedDomainRadioButton": function (event, template) {
    event.preventDefault();
    setTimeout(function () {
      Session.set("colorByPhamAbundance", false);
      Session.set("colorByConservedDomains", true);
      Session.set("colorByTMDomains", false);
      Session.set("colorByPhams", false);
    }, 200);
  },
  "change #TMDomainRadioButton": function (event, template) {
    event.preventDefault();
    setTimeout(function () {
      Session.set("colorByPhamAbundance", false);
      Session.set("colorByConservedDomains", false);
      Session.set("colorByTMDomains", true);
      Session.set("colorByPhams", false);
    }, 200);
  },
  "change #phamColorRadioButton": function (event, template) {
    event.preventDefault();
    setTimeout(function () {
      Session.set("colorByPhamAbundance", false);
      Session.set("colorByConservedDomains", false);
      Session.set("colorByTMDomains", false);
      Session.set("colorByPhams", true);
    }, 200);
  },

  "change #hspGroupsSwitch": function (event, template) {
    event.preventDefault();
    setTimeout(function () {
      Session.set("showhspGroups", event.target.checked);

      d3.selectAll(".hsp")
        .style("visibility", function () { return "visible"; })
        .transition()
        .delay(250)
        .duration(2000)
        .style("opacity", function () {
          if (Session.get("showhspGroups") === true) {
            return 0.3;
          }
          else {
            return 0;
          }
        })
        .transition().delay(2000)
        .style("visibility", function () {
          if (Session.get("showhspGroups") === true) {
            return "visible";
          }
          else {
            return "hidden";
          }
        });
    }, 200);
  },

  "click #retry-blast-btn": function (event, template) {
    event.preventDefault();
    var toRetry = failedBlastPairs.slice();
    failedBlastPairs = [];
    updateBlastBanners();
    toRetry.forEach(function (pair) {
      blast(pair.query, pair.subject);
    });
  },

  "click #clearSelection": function (event, template) {
    if (session_tRNAsHandler) {
      session_tRNAsHandler.stop();
    }

    d3.select("#clearSelection").style("opacity", 0);

    selectedGenomes.remove({});
    alignedGenomes.remove({});
    failedBlastPairs = [];
    updateBlastBanners();
    hspData = [];
    var dataset = Session.get('currentDataset');

    svgMap.selectAll(".hspGroup").remove();
  },
  "click #expand_all": function (event, template) {
    Session.set('expandAllClusters', true);

    // Bootstrap: remove 'collapsed' from buttons, add 'show' to collapse targets
    $("#cluster-list .accordion-button").removeClass("collapsed").attr("aria-expanded", "true");
    $("#cluster-list .accordion-collapse").addClass("show");
    
    updateCollapsibleState();
  },
  "click #scroll_top": function (event, template) {
    $("html, body").animate({ scrollTop: 0 }, "slow");
  },

  "click #collapse_all": function (event, template) {
    Session.set('expandAllClusters', false);

    // Bootstrap: add 'collapsed' to buttons, remove 'show' from collapse targets
    $("#cluster-list .accordion-button").addClass("collapsed").attr("aria-expanded", "false");
    $("#cluster-list .accordion-collapse").removeClass("show");
    
    updateCollapsibleState();

    $("html, body").animate({ scrollTop: 0 }, "slow");

  }
});

Template.registerHelper('clusterIsChecked', function (phagesByHelper) {
  if (!phagesByHelper || !Array.isArray(phagesByHelper)) return false;
  
  let r = true;
  phagesByHelper.forEach(function (phage) {
    if (selectedGenomes.find({ "phagename": phage.phagename }).count() == 0) {
      r = false;
    }
  });
  return r;
});

Template.registerHelper('phageIsChecked', function (input) {
  return selectedGenomes.find({ "phagename": input }).count() > 0;
});

Template.cluster.onCreated(function() {
});

Template.cluster.events({
});

Template.cluster.helpers({
  selectedCount: function () {
    // 'this' is the cluster object from the #each loop
    const cluster = this.cluster;
    const subcluster = this.subcluster;
    const count = selectedGenomes.find({ cluster: cluster, subcluster: subcluster }).count();
    return count === 0 ? "" : count;
  },
  selectedClass: function () {
    const cluster = this.cluster;
    const subcluster = this.subcluster;
    const count = selectedGenomes.find({ cluster: cluster, subcluster: subcluster }).count();
    return count === 0 ? "badge" : "purple new badge";
  },
  dataBadgeCaption: function () {
    const cluster = this.cluster;
    const subcluster = this.subcluster;
    const count = selectedGenomes.find({ cluster: cluster, subcluster: subcluster }).count();
    if (count === 0) return "";
    return count === 1 ? "selected genome" : "selected genomes";
  },
  favoriteSubcluster: function (cluster, subcluster) {
    // Deprecated favorites system.
    return "grey-text";
  }
});

Template.mapSettingsModal.helpers({
  schemaVersionMin11: function () {
    let dataset = Datasets.findOne({ name: Session.get('currentDataset') })
    return dataset && dataset["schema version"] >= 11;
  },
  'blastSwitchState': function () {
    return Session.get("showhspGroups");
  },
  'phamLabelsSwitchState': function () {
    return Session.get("showPhamLabels");
  },
  'functionLabelsSwitchState': function () {
    return Session.get("showFunctionLabels");
  },
  'phamAbundanceState': function () {
    return Session.get("colorByPhamAbundance");
  },
  'conservedDomainState': function () {
    return Session.get("colorByConservedDomains");
  },
  'TMDomainState': function () {
    return Session.get("colorByTMDomains")
  },
  'phamColorState': function () {
    return Session.get("colorByPhams");
  }

});
