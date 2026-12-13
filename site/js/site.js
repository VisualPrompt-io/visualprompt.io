// visualprompt.io: the frontpage's small interactions (plans switch, lens and frame keys, style
// keys). Progressive enhancement only: without this file every section still reads, the plans show
// both prices, the viewfinder shows 21 mm at 16:9 and the six sprites show as a grid.
// No framework, no storage, no network requests of its own.
(function () {
  "use strict";

  function all(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  function pressed(keys) {
    return keys.filter(function (k) { return k.getAttribute("aria-pressed") === "true"; })[0] || keys[0];
  }

  function press(keys, chosen) {
    keys.forEach(function (k) { k.setAttribute("aria-pressed", String(k === chosen)); });
  }

  // Plans: monthly or yearly prices.
  var pricing = document.querySelector(".pricing");
  if (pricing) {
    var billingKeys = all(".billing-key", pricing);
    billingKeys.forEach(function (key) {
      key.addEventListener("click", function () {
        press(billingKeys, key);
        pricing.setAttribute("data-billing", key.getAttribute("data-billing"));
      });
    });
  }

  // Lens and frame: one still of the hero stage per lens; the frame trims its sides.
  var vf = document.querySelector(".vf");
  var lensKeys = all(".lens-tile");
  var frameKeys = all(".frame-tile");
  if (vf && lensKeys.length && frameKeys.length) {
    var vfFrame = vf.querySelector(".vf-frame");
    var vfImg = vf.querySelector(".vf-img");
    var vfReadout = vf.querySelector(".vf-readout");
    var lensReadout = document.getElementById("lens-readout");
    var frameReadout = document.getElementById("frame-readout");
    var lens = pressed(lensKeys);
    var frame = pressed(frameKeys);
    var stills = function (mm) {
      return "/img/vf-" + mm + "-640.webp 640w, /img/vf-" + mm + "-1280.webp 1280w";
    };

    var render = function () {
      var mm = lens.getAttribute("data-mm");
      var id = frame.getAttribute("data-frame");
      if (vfImg.getAttribute("data-mm") !== mm) {
        vfImg.setAttribute("data-mm", mm);
        vfImg.srcset = stills(mm);
        vfImg.src = "/img/vf-" + mm + "-1280.webp";
      }
      vfFrame.style.setProperty("--ratio", frame.getAttribute("data-ratio"));
      lensReadout.textContent = mm + " mm · " + lens.getAttribute("data-fov") + "°";
      frameReadout.textContent = id;
      vfReadout.textContent = mm + " mm · " + id + " · " + frame.getAttribute("data-out");
    };

    // Fetch the other lenses' stills once the visitor reaches for the keys, so a swap is instant.
    var lensesWarm = false;
    var warmLenses = function () {
      if (lensesWarm) return;
      lensesWarm = true;
      lensKeys.forEach(function (key) {
        var pre = new Image();
        pre.sizes = vfImg.sizes;
        pre.srcset = stills(key.getAttribute("data-mm"));
      });
    };
    var lensGroup = lensKeys[0].parentElement;
    lensGroup.addEventListener("pointerenter", warmLenses);
    lensGroup.addEventListener("focusin", warmLenses);

    vfImg.setAttribute("data-mm", lens.getAttribute("data-mm"));
    lensKeys.forEach(function (key) {
      key.addEventListener("click", function () {
        lens = key;
        press(lensKeys, key);
        render();
      });
    });
    frameKeys.forEach(function (key) {
      key.addEventListener("click", function () {
        frame = key;
        press(frameKeys, key);
        render();
      });
    });
  }

  // Styles: one teapot sprite, swapped by the style keys.
  var styleKeys = all(".style-key");
  var sprites = all(".sprite");
  if (styleKeys.length && sprites.length) {
    // Without script the six sprites are a grid of small tiles; with it, one big one.
    sprites.forEach(function (li) {
      var img = li.querySelector("img");
      if (img) img.sizes = "(min-width: 720px) 360px, 90vw";
    });
    var warmed = false;
    var warm = function () {
      if (warmed) return;
      warmed = true;
      sprites.forEach(function (li) {
        var img = li.querySelector("img");
        if (img) img.loading = "eager";
      });
    };
    var group = styleKeys[0].parentElement;
    group.addEventListener("pointerenter", warm);
    group.addEventListener("focusin", warm);

    styleKeys.forEach(function (key) {
      key.addEventListener("click", function () {
        warm();
        press(styleKeys, key);
        var style = key.getAttribute("data-style");
        sprites.forEach(function (li) {
          li.classList.toggle("is-current", li.getAttribute("data-style") === style);
        });
      });
    });
  }
})();
