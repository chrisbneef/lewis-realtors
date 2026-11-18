/* Lewis Realtors - parks map (Leaflet via CDN).
   Reads its config from a JSON script tag:
   { points: [{ name, slug, coord: [lng,lat], kicker, strong? }], focus: slug | null,
     boundary: MultiPolygon coordinates ([lng,lat]) | null }.
   Every park is a sky dot that links to its page. `focus` is the park the page
   is about; `strong` points (boat ramps on the river map) are drawn solid. */

(function () {
  "use strict";

  const el = document.getElementById("parks-map");
  if (!el || typeof L === "undefined") return;

  let cfg;
  try {
    cfg = JSON.parse(document.getElementById("parks-map-data").textContent);
  } catch (e) {
    return;
  }
  if (!cfg || !Array.isArray(cfg.points) || !cfg.points.length) return;

  const map = L.map(el, { scrollWheelZoom: false, zoomControl: true, attributionControl: true });

  // Frame the view before adding any layer: Leaflet defers layers on a map with
  // no view, so the tile container would not exist yet for the filter below.
  const toLatLng = (p) => [p.coord[1], p.coord[0]]; // Leaflet wants [lat, lng]
  const focusPoint = cfg.focus ? cfg.points.find((p) => p.slug === cfg.focus) : null;
  if (focusPoint) map.setView(toLatLng(focusPoint), 15);
  else map.fitBounds(L.latLngBounds(cfg.points.map(toLatLng)), { padding: [34, 34], maxZoom: 15 });

  // Same muted OpenStreetMap tiles as the neighborhood boundary map.
  const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    maxZoom: 19,
  }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>');
  tiles.getContainer().style.filter = "grayscale(1) sepia(0.28) brightness(1.1) contrast(0.72)";

  if (Array.isArray(cfg.boundary) && cfg.boundary.length) {
    L.geoJSON(
      { type: "Feature", geometry: { type: "MultiPolygon", coordinates: cfg.boundary } },
      { style: { color: "#9a812f", weight: 1.5, fillColor: "#c1ac5e", fillOpacity: 0.08 }, interactive: false }
    ).addTo(map);
  }

  // Popups are built as DOM nodes, never as HTML strings.
  const popupFor = (p, isFocus) => {
    const box = document.createElement("div");
    box.className = "pm-pop";
    const name = document.createElement("strong");
    name.textContent = p.name;
    box.appendChild(name);
    if (p.kicker) {
      const k = document.createElement("span");
      k.textContent = p.kicker;
      box.appendChild(k);
    }
    if (!isFocus) {
      const a = document.createElement("a");
      a.href = "/community/parks/" + p.slug;
      a.textContent = "See this park";
      box.appendChild(a);
    }
    return box;
  };
  // Leaflet treats a string tooltip as HTML, so hand it a text-only node.
  const labelFor = (p) => {
    const span = document.createElement("span");
    span.textContent = p.name;
    return span;
  };

  // Draw the focus park last so it sits on top of its neighbors.
  const ordered = cfg.points.slice().sort((a, b) => (a.slug === cfg.focus) - (b.slug === cfg.focus));
  ordered.forEach((p) => {
    const isFocus = p.slug === cfg.focus;
    const ll = toLatLng(p);
    const dimmed = cfg.focus && !isFocus;
    const solid = isFocus || p.strong;
    if (isFocus) {
      // A gold halo, so "this park" is unmistakable among its neighbors.
      L.circleMarker(ll, { radius: 20, color: "#9a812f", weight: 1.5, fill: false, interactive: false }).addTo(map);
    }
    const dot = L.circleMarker(ll, {
      radius: isFocus ? 11 : p.strong ? 9 : dimmed ? 5 : 7,
      color: solid ? "#ffffff" : "#3f7ea3",
      weight: isFocus ? 3 : solid ? 2 : 1.5,
      fillColor: solid ? "#3f7ea3" : "#9cd3ef",
      fillOpacity: solid ? 1 : dimmed ? 0.55 : 0.85,
      opacity: dimmed ? 0.7 : 1,
    })
      .addTo(map)
      .bindPopup(popupFor(p, isFocus), { closeButton: false, offset: [0, -4] })
      .bindTooltip(labelFor(p), { direction: "top", offset: [0, -8] });
    // Dots are a pointer convenience. Keyboard and screen-reader users get the
    // same parks as plain links in the page, so keep 31 unnamed stops out of
    // the tab order.
    const node = dot.getElement();
    if (node) {
      node.setAttribute("tabindex", "-1");
      node.setAttribute("aria-hidden", "true");
    }
  });
})();
