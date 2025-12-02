// App State
let currentLanguage = 'en';
let campusData;
const pathLayer = L.layerGroup();
let currentRoute = [];
let routeMarker = null;
let animationId = null;
let selectedBuilding = null;
let selectedFloor = 0;
let selectionMode = 'from';
let allLayers = [];
let currentFloorFilter = 'all';
let map;

// Page Navigation
function showPage(pageId) {
    document.querySelectorAll('.page').forEach(page => page.classList.remove('active'));
    document.getElementById(pageId).classList.add('active');
    
    document.querySelectorAll('.nav-item').forEach(nav => nav.classList.remove('active'));
    const navItems = document.querySelectorAll('.nav-item');
    const pageIndex = ['home-page', 'search-page', 'map-page'].indexOf(pageId);
    if (pageIndex >= 0 && navItems[pageIndex]) {
        navItems[pageIndex].classList.add('active');
    }
    
    if (pageId === 'map-page' && map) {
        setTimeout(() => map.invalidateSize(), 100);
    }
}

function toggleLanguage() {
    currentLanguage = currentLanguage === 'en' ? 'ar' : 'en';
    document.documentElement.setAttribute('dir', currentLanguage === 'ar' ? 'rtl' : 'ltr');
    document.getElementById('langToggle').textContent = currentLanguage === 'en' ? 'عربي' : 'English';
    updateLanguage();
}

function updateLanguage() {
    document.querySelectorAll('[data-en]').forEach(element => {
        const text = currentLanguage === 'ar' ? element.getAttribute('data-ar') : element.getAttribute('data-en');
        if (text) element.textContent = text;
    });
    
    document.querySelectorAll('[data-placeholder-en]').forEach(element => {
        const placeholder = currentLanguage === 'ar' ? element.getAttribute('data-placeholder-ar') : element.getAttribute('data-placeholder-en');
        if (placeholder) element.placeholder = placeholder;
    });
}

function showQuickRoute(from, to) {
    showPage('map-page');
    setTimeout(() => {
        document.getElementById('fromRoom').value = from;
        document.getElementById('toRoom').value = to;
        showPath();
    }, 300);
}

// Initialize Map
function initMap() {
    map = L.map('map', {
        center: [25.2854, 55.4768],
        zoom: 17,
        minZoom: 15,
        maxZoom: 21,
        zoomSnap: 0.5
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxNativeZoom: 19,
        maxZoom: 21
    }).addTo(map);

    pathLayer.addTo(map);
}

// Utility Functions
function sqr(x){ return x*x; }
function d2([x1,y1],[x2,y2]){ return sqr(x1-x2)+sqr(y1-y2); }
function dist(a, b) { return Math.sqrt(d2(a,b)); }

function polylineLength(coords){
    let len = 0;
    for(let i=1;i<coords.length;i++){
        len += dist(coords[i-1], coords[i]);
    }
    return len;
}

function metersToDistance(meters) {
    if (meters < 1000) return Math.round(meters) + 'm';
    return (meters / 1000).toFixed(2) + 'km';
}

function metersToTime(meters) {
    const walkingSpeed = 1.4;
    const seconds = meters / walkingSpeed;
    const minutes = Math.round(seconds / 60);
    if (minutes < 1) return '< 1 min';
    return minutes + ' min';
}

function nearestVertexIdx(poly, pt){
    let best=0, bd=d2(poly[0],pt);
    for(let i=1;i<poly.length;i++){
        const dd=d2(poly[i],pt);
        if(dd<bd){bd=dd;best=i;}
    }
    return best;
}

// Floor Detection
function inferFloorFromRoomId(roomId){
    if(!roomId) return 0;
    const part = (roomId.split('-')[1]||'').trim();
    const ch = part[0];
    const n = parseInt(ch,10);
    return isNaN(n)? 0 : n;
}

function inferFloorFromPathId(pathId){
    if(!pathId) return null;
    const match = pathId.match(/-f(\d+)-/);
    return match ? parseInt(match[1], 10) : null;
}

function getFloor(feature){
    if(feature?.properties?.floor !== undefined && feature.properties.floor !== null)
        return feature.properties.floor;
    
    if(feature?.properties?.path_id){
        const pf = inferFloorFromPathId(feature.properties.path_id);
        if(pf !== null) return pf;
    }
    
    if(feature?.properties?.room_id)
        return inferFloorFromRoomId(feature.properties.room_id);
    
    return 0;
}

// Pathfinding
function sliceAlongBestPath(paths, a, b, targetFloor = null){
    if(!paths.length) return null;
    
    let candidatePaths = paths;
    if(targetFloor !== null){
        candidatePaths = paths.filter(p => getFloor(p) === targetFloor);
        if(candidatePaths.length === 0) candidatePaths = paths;
    }
    
    let bestSeg=null, bestScore=Infinity;
    for(const p of candidatePaths){
        const poly = p.geometry.coordinates;
        if(!poly || poly.length < 2) continue;

        const ia = nearestVertexIdx(poly, a);
        const ib = nearestVertexIdx(poly, b);
        const seg = ia<=ib ? poly.slice(ia, ib+1) : poly.slice(ib, ia+1).reverse();
        if(seg.length < 2) continue;

        const segLen = polylineLength(seg);
        if(segLen < bestScore){
            bestScore = segLen;
            bestSeg = seg;
        }
    }
    return bestSeg;
}

function findEntrance(buildingId, fromPoint){
    const es = campusData.features.filter(f =>
        f.properties.type==='entrance' &&
        f.properties.building_id===buildingId
    );
    if(!es.length) return null;
    const mains = es.filter(e => e.properties.is_main===true);
    const pool = mains.length? mains : es;
    let best = pool[0], bd = d2(fromPoint, best.geometry.coordinates);
    for(const e of pool.slice(1)){
        const dd = d2(fromPoint, e.geometry.coordinates);
        if(dd<bd){ best=e; bd=dd; }
    }
    return best.geometry.coordinates;
}

function nearestConnector(buildingId, floorA, floorB, fromPoint){
    const connectors = campusData.features.filter(f =>
        f.properties.type==='connector' &&
        f.properties.building_id===buildingId &&
        Array.isArray(f.properties.levels) &&
        f.properties.levels.includes(floorA) &&
        f.properties.levels.includes(floorB)
    );
    if(!connectors.length) return null;
    let best = connectors[0], bd = d2(fromPoint, best.geometry.coordinates);
    for(const c of connectors.slice(1)){
        const dd = d2(fromPoint, c.geometry.coordinates);
        if(dd<bd){ best=c; bd=dd; }
    }
    return best.geometry.coordinates;
}

function drawChain(coords, color){
    if (!coords || coords.length < 2) return;
    const latlngs = coords.map(([lng, lat]) => [lat, lng]);
    L.polyline(latlngs, { color, weight: 4 }).addTo(pathLayer);

    if (currentRoute.length === 0) {
        currentRoute = latlngs.slice();
    } else {
        const last = currentRoute[currentRoute.length - 1];
        const first = latlngs[0];
        if (last[0] === first[0] && last[1] === first[1]) {
            currentRoute = currentRoute.concat(latlngs.slice(1));
        } else {
            currentRoute = currentRoute.concat(latlngs);
        }
    }
}

function indoorSegment(buildingId, a, b, targetFloor = null){
    const indoorPaths = campusData.features.filter(f => {
        if (f.properties.type !== 'path') return false;
        if (buildingId && f.properties.building_id !== buildingId) return false;
        const pt = (f.properties.path_type || 'indoor').toLowerCase();
        return pt === 'indoor';
    });

    if (!indoorPaths.length) return [a, b];
    const seg = sliceAlongBestPath(indoorPaths, a, b, targetFloor);
    if (!seg || !seg.length) return [a, b];

    const out = [];
    if (d2(a, seg[0]) > 0) out.push(a);
    out.push(...seg);
    if (d2(out[out.length - 1], b) > 0) out.push(b);
    return out;
}

function outdoorSegment(entrA, entrB){
    const outs = campusData.features.filter(f => {
        if (f.properties.type !== 'path') return false;
        const pt = (f.properties.path_type || 'outdoor').toLowerCase();
        return pt === 'outdoor';
    });

    if (!outs.length) return [entrA, entrB];
    const seg = sliceAlongBestPath(outs, entrA, entrB);
    if (!seg || !seg.length) return [entrA, entrB];

    const out = [];
    if (d2(entrA, seg[0]) > 0) out.push(entrA);
    out.push(...seg);
    if (d2(out[out.length - 1], entrB) > 0) out.push(entrB);
    return out;
}

// Route Calculation
function showPath(){
    pathLayer.clearLayers();
    currentRoute = [];

    if (animationId) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }
    if (routeMarker) {
        map.removeLayer(routeMarker);
        routeMarker = null;
    }

    const fromId = document.getElementById('fromRoom').value.trim();
    const toId = document.getElementById('toRoom').value.trim();
    
    if(!fromId || !toId){
        showStatus('Please select both FROM and TO rooms from the panel', 'warning');
        return;
    }

    const fromRoom = campusData.features.find(f => f.properties.type==='room' && f.properties.room_id===fromId);
    const toRoom = campusData.features.find(f => f.properties.type==='room' && f.properties.room_id===toId);

    if(!fromRoom || !toRoom){
        showStatus('Room not found!', 'error');
        return;
    }

    const start = fromRoom.geometry.coordinates;
    const end = toRoom.geometry.coordinates;
    const bA = fromRoom.properties.building_id;
    const bB = toRoom.properties.building_id;
    const fA = getFloor(fromRoom);
    const fB = getFloor(toRoom);

    if(bA === bB){
        if(fA === fB){
            const seg = indoorSegment(bA, start, end, fA);
            drawChain(seg, 'red');
            filterRoomsForRoute(fromId, toId);
            zoomToPath();
            startAnimation();
            updateRouteInfo();
            return;
        } else {
            const conn = nearestConnector(bA, fA, fB, start);
            if(!conn){
                showStatus(`No connector between floors ${fA} and ${fB}`, 'error');
                return;
            }
            const seg1 = indoorSegment(bA, start, conn, fA);
            const seg2 = indoorSegment(bA, conn, end, fB);
            drawChain(seg1, 'red');
            drawChain(seg2, 'green');
            filterRoomsForRoute(fromId, toId);
            zoomToPath();
            startAnimation();
            updateRouteInfo();
            return;
        }
    }

    const entrA = findEntrance(bA, start);
    const entrB = findEntrance(bB, end);
    if(!entrA || !entrB){
        showStatus('Missing entrance for one of the buildings', 'error');
        return;
    }

    let segs = [];

    if(fA !== 0){
        const connDown = nearestConnector(bA, fA, 0, start);
        if(!connDown){ 
            showStatus(`No connector to ground in ${bA}`, 'error');
            return; 
        }
        segs.push({ coords: indoorSegment(bA, start, connDown, fA), color: 'red' });
        segs.push({ coords: indoorSegment(bA, connDown, entrA, 0), color: 'orange' });
    } else {
        segs.push({ coords: indoorSegment(bA, start, entrA, fA), color: 'red' });
    }

    const segM = outdoorSegment(entrA, entrB);
    segs.push({ coords: segM, color: 'blue' });

    if(fB !== 0){
        const connUp = nearestConnector(bB, 0, fB, entrB);
        if(!connUp){ 
            showStatus(`No connector to floor ${fB} in ${bB}`, 'error');
            return; 
        }
        segs.push({ coords: indoorSegment(bB, entrB, connUp, 0), color: 'orange' });
        segs.push({ coords: indoorSegment(bB, connUp, end, fB), color: 'green' });
    } else {
        segs.push({ coords: indoorSegment(bB, entrB, end, fB), color: 'red' });
    }

    for(const s of segs) drawChain(s.coords, s.color);
    filterRoomsForRoute(fromId, toId);
    zoomToPath();
    startAnimation();
    updateRouteInfo();
}

// Filter rooms to show only FROM and TO
function filterRoomsForRoute(fromId, toId) {
    allLayers.forEach(layer => {
        if (layer.feature) {
            const feature = layer.feature;
            const featureType = feature.properties.type;
            const roomId = feature.properties.room_id;
            
            // Hide all room markers except FROM and TO
            if (featureType === 'room') {
                if (roomId === fromId || roomId === toId) {
                    layer.addTo(map);
                } else {
                    map.removeLayer(layer);
                }
            }
            // Keep buildings, paths, entrances, connectors visible
            else if (featureType === 'building' || featureType === 'path' || 
                     featureType === 'entrance' || featureType === 'connector') {
                layer.addTo(map);
            }
        }
    });
}

// Zoom to fit the entire path
function zoomToPath() {
    if (!currentRoute || currentRoute.length === 0) return;
    
    // Create bounds from all points in the route
    const bounds = L.latLngBounds(currentRoute);
    
    // Fit map to bounds with padding
    map.fitBounds(bounds, {
        padding: [50, 50],
        maxZoom: 19,
        animate: true,
        duration: 1
    });
}

function updateRouteInfo(){
    let totalDistance = 0;
    
    for(let i = 1; i < currentRoute.length; i++){
        const p1 = currentRoute[i-1];
        const p2 = currentRoute[i];
        const latDist = (p2[0] - p1[0]) * 111320;
        const lngDist = (p2[1] - p1[1]) * 111320 * Math.cos(p1[0] * Math.PI / 180);
        totalDistance += Math.sqrt(latDist * latDist + lngDist * lngDist);
    }

    document.getElementById('distance-value').textContent = metersToDistance(totalDistance);
    document.getElementById('time-value').textContent = metersToTime(totalDistance);
    document.getElementById('route-info').classList.add('visible');
}

function clearPath() {
    pathLayer.clearLayers();
    currentRoute = [];

    if (animationId) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }
    if (routeMarker) {
        map.removeLayer(routeMarker);
        routeMarker = null;
    }
    
    map.eachLayer(layer => {
        if(layer.options && layer.options.className === 'selected-room-highlight'){
            map.removeLayer(layer);
        }
    });
    
    document.getElementById('fromRoom').value = '';
    document.getElementById('toRoom').value = '';
    selectionMode = 'from';
    
    // Restore all room markers
    restoreAllRooms();
    
    // Reset map view to initial position
    map.setView([25.2854, 55.4768], 17);
    
    renderRoomsList();
    document.getElementById('route-info').classList.remove('visible');
}

// Restore all room markers to default view
function restoreAllRooms() {
    allLayers.forEach(layer => {
        if (layer.feature) {
            const feature = layer.feature;
            const featureType = feature.properties.type;
            
            // Show all features based on current floor filter
            if (currentFloorFilter === 'all') {
                layer.addTo(map);
            } else {
                const targetFloor = parseInt(currentFloorFilter);
                const featureFloor = getFloor(feature);
                
                if (featureType === 'building' || 
                    (featureType === 'path' && feature.properties.path_type === 'outdoor')) {
                    layer.addTo(map);
                } else if (featureFloor === targetFloor) {
                    layer.addTo(map);
                } else if (featureType === 'connector' && 
                           Array.isArray(feature.properties.levels) && 
                           feature.properties.levels.includes(targetFloor)) {
                    layer.addTo(map);
                } else {
                    map.removeLayer(layer);
                }
            }
        }
    });
}

// Animation
function startAnimation() {
    if (!currentRoute || currentRoute.length < 2) return;

    if (animationId) cancelAnimationFrame(animationId);
    if (routeMarker) map.removeLayer(routeMarker);

    const polylines = pathLayer.getLayers().filter(l => l instanceof L.Polyline);

    let coloredRoute = [];
    for (const line of polylines) {
        const color = line.options.color;
        const pts = line.getLatLngs();
        for (let j = 0; j < pts.length; j++) {
            coloredRoute.push({ p: pts[j], color: color });
        }
    }

    if (coloredRoute.length < 2) return;

    polylines.forEach(line => line.setStyle({ opacity: 0.3, weight: 2 }));

    routeMarker = L.circleMarker(coloredRoute[0].p, {
        radius: 7,
        color: coloredRoute[0].color,
        fillColor: '#fff',
        fillOpacity: 1,
        weight: 3
    }).addTo(map);

    let trailSegments = [];
    let i = 0;
    let t = 0;
    const speed = 0.015;

    function step() {
        if (i >= coloredRoute.length - 1) {
            routeMarker.setLatLng(coloredRoute[coloredRoute.length - 1].p);
            polylines.forEach(line => line.setStyle({ opacity: 1, weight: 4 }));
            return;
        }

        const p1 = coloredRoute[i].p;
        const p2 = coloredRoute[i + 1].p;
        const colorNow = coloredRoute[i].color;

        const lat = p1.lat + (p2.lat - p1.lat) * t;
        const lng = p1.lng + (p2.lng - p1.lng) * t;
        const pos = L.latLng(lat, lng);

        routeMarker.setLatLng(pos);
        routeMarker.setStyle({ color: colorNow });

        const trailPoints = [];
        let currentColor = coloredRoute[0].color;
        let currentSegment = [coloredRoute[0].p];

        for (let j = 1; j <= i; j++) {
            if (coloredRoute[j].color === currentColor) {
                currentSegment.push(coloredRoute[j].p);
            } else {
                trailPoints.push({ coords: currentSegment, color: currentColor });
                currentColor = coloredRoute[j].color;
                currentSegment = [coloredRoute[j].p];
            }
        }
        
        currentSegment.push(pos);
        trailPoints.push({ coords: currentSegment, color: currentColor });

        trailSegments.forEach(seg => pathLayer.removeLayer(seg));
        trailSegments = [];

        trailPoints.forEach(segment => {
            const line = L.polyline(segment.coords, { 
                color: segment.color, 
                weight: 5,
                opacity: 0.8
            }).addTo(pathLayer);
            trailSegments.push(line);
        });

        t += speed;
        if (t >= 1) {
            t = 0;
            i++;
        }

        animationId = requestAnimationFrame(step);
    }

    animationId = requestAnimationFrame(step);
}

// Floor Filter
function filterFloor() {
    const filterValue = document.getElementById('floorFilter').value;
    currentFloorFilter = filterValue;

    allLayers.forEach(layer => {
        if (layer.feature) {
            const feature = layer.feature;
            const featureFloor = getFloor(feature);
            const featureType = feature.properties.type;

            if (filterValue === 'all') {
                layer.addTo(map);
            } else {
                const targetFloor = parseInt(filterValue);
                
                if (featureType === 'building' || 
                    (featureType === 'path' && feature.properties.path_type === 'outdoor')) {
                    layer.addTo(map);
                }
                else if (featureFloor === targetFloor) {
                    layer.addTo(map);
                }
                else if (featureType === 'connector' && 
                         Array.isArray(feature.properties.levels) && 
                         feature.properties.levels.includes(targetFloor)) {
                    layer.addTo(map);
                }
                else {
                    map.removeLayer(layer);
                }
            }
        }
    });
}

function updateFloorFilterOptions() {
    const floors = [...new Set(
        campusData.features
            .filter(f => f.properties.type === 'room')
            .map(f => getFloor(f))
    )].sort((a, b) => a - b);

    const select = document.getElementById('floorFilter');
    select.innerHTML = '<option value="all">All Floors</option>';
    
    floors.forEach(floor => {
        const option = document.createElement('option');
        option.value = floor;
        option.textContent = floor === 0 ? 'Ground Floor' : `Floor ${floor}`;
        select.appendChild(option);
    });
}

// UI Functions
function togglePanel(){
    const panel = document.getElementById('selector-panel');
    const toggle = document.getElementById('panel-toggle');
    panel.classList.toggle('hidden');
    toggle.classList.toggle('panel-open');
    toggle.textContent = panel.classList.contains('hidden') ? '☰' : '✖';
}

function renderBuildingTabs(){
    const buildings = [...new Set(
        campusData.features
            .filter(f => f.properties.type === 'room')
            .map(f => f.properties.building_id)
    )].sort();

    const tabsContainer = document.getElementById('building-tabs');
    tabsContainer.innerHTML = '';

    buildings.forEach((bldg, idx) => {
        const btn = document.createElement('button');
        btn.className = 'building-tab' + (idx === 0 ? ' active' : '');
        btn.textContent = bldg.toUpperCase();
        btn.onclick = () => selectBuilding(bldg);
        tabsContainer.appendChild(btn);
    });

    if(buildings.length > 0){
        selectedBuilding = buildings[0];
        renderFloorSelector();
    }
}

function selectBuilding(buildingId){
    selectedBuilding = buildingId;
    
    document.querySelectorAll('.building-tab').forEach(tab => {
        tab.classList.remove('active');
        if(tab.textContent === buildingId.toUpperCase()){
            tab.classList.add('active');
        }
    });

    renderFloorSelector();
}

function renderFloorSelector(){
    const rooms = campusData.features.filter(f => 
        f.properties.type === 'room' && 
        f.properties.building_id === selectedBuilding
    );

    const floors = [...new Set(rooms.map(r => getFloor(r)))].sort((a,b) => a-b);

    const floorContainer = document.getElementById('floor-selector');
    floorContainer.innerHTML = '';

    floors.forEach((floor, idx) => {
        const btn = document.createElement('button');
        btn.className = 'floor-btn' + (idx === 0 ? ' active' : '');
        btn.textContent = floor === 0 ? 'Ground' : `Floor ${floor}`;
        btn.onclick = () => selectFloor(floor);
        floorContainer.appendChild(btn);
    });

    if(floors.length > 0){
        selectedFloor = floors[0];
        renderRoomsList();
    }
}

function selectFloor(floor){
    selectedFloor = floor;
    
    document.querySelectorAll('.floor-btn').forEach(btn => {
        btn.classList.remove('active');
    });
    event.target.classList.add('active');

    renderRoomsList();
}

function renderRoomsList(){
    const rooms = campusData.features.filter(f => 
        f.properties.type === 'room' && 
        f.properties.building_id === selectedBuilding &&
        getFloor(f) === selectedFloor
    );

    const listContainer = document.getElementById('rooms-list');
    listContainer.innerHTML = '';

    if(rooms.length === 0){
        listContainer.innerHTML = '<div class="empty-state">No rooms on this floor</div>';
        return;
    }

    rooms.sort((a, b) => {
        const idA = a.properties.room_id || '';
        const idB = b.properties.room_id || '';
        return idA.localeCompare(idB);
    });

    rooms.forEach(room => {
        const item = document.createElement('div');
        item.className = 'room-item';
        
        const fromVal = document.getElementById('fromRoom').value;
        const toVal = document.getElementById('toRoom').value;
        if(room.properties.room_id === fromVal || room.properties.room_id === toVal){
            item.classList.add('selected');
        }

        const info = document.createElement('div');
        
        const roomId = document.createElement('div');
        roomId.className = 'room-id';
        roomId.textContent = room.properties.room_id;
        info.appendChild(roomId);

        if(room.properties.name){
            const roomName = document.createElement('div');
            roomName.className = 'room-name';
            roomName.textContent = room.properties.name;
            info.appendChild(roomName);
        }

        const badge = document.createElement('div');
        badge.className = 'room-floor-badge';
        badge.textContent = 'F' + selectedFloor;

        item.appendChild(info);
        item.appendChild(badge);

        item.onclick = () => selectRoom(room.properties.room_id);

        listContainer.appendChild(item);
    });
}

function selectRoom(roomId){
    const fromInput = document.getElementById('fromRoom');
    const toInput = document.getElementById('toRoom');

    if(!fromInput.value){
        fromInput.value = roomId;
        selectionMode = 'to';
    } else if(!toInput.value){
        toInput.value = roomId;
        selectionMode = 'from';
    } else {
        if(selectionMode === 'from'){
            fromInput.value = roomId;
            selectionMode = 'to';
        } else {
            toInput.value = roomId;
            selectionMode = 'from';
        }
    }

    renderRoomsList();
    highlightSelectedRooms();
}

function highlightSelectedRooms(){
    map.eachLayer(layer => {
        if(layer.options && layer.options.className === 'selected-room-highlight'){
            map.removeLayer(layer);
        }
    });

    const fromId = document.getElementById('fromRoom').value;
    const toId = document.getElementById('toRoom').value;

    [fromId, toId].forEach((roomId, idx) => {
        if(!roomId) return;
        
        const room = campusData.features.find(f => 
            f.properties.type === 'room' && 
            f.properties.room_id === roomId
        );
        
        if(room){
            const [lng, lat] = room.geometry.coordinates;
            const color = idx === 0 ? '#00ff00' : '#ff0000';
            
            L.circleMarker([lat, lng], {
                radius: 10,
                fillColor: color,
                color: color,
                weight: 3,
                fillOpacity: 0.6,
                className: 'selected-room-highlight'
            }).addTo(map).bindTooltip(
                `${idx === 0 ? 'FROM' : 'TO'}: ${roomId}`,
                { permanent: false, direction: 'top' }
            );
        }
    });
}

function showStatus(message, type) {
    let status = document.querySelector('.status-message:not(.hidden)');
    if (!status) {
        status = document.createElement('div');
        status.className = `status-message status-${type}`;
        document.body.appendChild(status);
    } else {
        status.className = `status-message status-${type}`;
    }
    
    status.textContent = message;
    status.classList.remove('hidden');
    
    setTimeout(() => {
        status.classList.add('hidden');
        setTimeout(() => status.remove(), 300);
    }, 4000);
}

// Load Data
function loadCampusData() {
    // ⬇️ CHANGE YOUR GEOJSON FILENAME HERE ⬇️
    const GEOJSON_FILE = './data/campus.geojson'; // Change this to your file name
    
    fetch(GEOJSON_FILE)
        .then(response => {
            if (!response.ok) {
                throw new Error('HTTP error ' + response.status);
            }
            return response.json();
        })
        .then(data => {
            campusData = data;
            allLayers = [];

            const geoJsonLayer = L.geoJSON(campusData, {
                style: feature => {
                    const t = feature.properties.type;

                    if (t === 'building')
                        return { color: '#888', fillColor: '#f0e6c0', fillOpacity: 0.4 };

                    if (t === 'path') {
                        const pt = (feature.properties.path_type || 'indoor').toLowerCase();
                        if (pt === 'indoor')
                            return { color: 'gray', dashArray: '5,5', weight: 2 };
                        if (pt === 'outdoor')
                            return { color: '#555', weight: 2 };
                    }

                    return {};
                },
                pointToLayer: (feature, latlng) => {
                    const p = feature.properties;
                    if (p.type === 'room') {
                        return L.circleMarker(latlng, { 
                            radius: 6, fillColor: '#1e88e5', color: '#0d47a1',
                            weight: 1, fillOpacity: 0.8 
                        }).bindTooltip(p.room_id + (p.name ? '<br>' + p.name : ''));
                    }
                    if (p.type === 'entrance')
                        return L.circleMarker(latlng, { 
                            radius: 5, fillColor: 'green', color: 'green',
                            weight: 1, fillOpacity: 0.9 
                        }).bindTooltip(`${p.building_id} entrance${p.is_main ? ' (main)' : ''}`);
                    if (p.type === 'connector')
                        return L.circleMarker(latlng, { 
                            radius: 7, fillColor: '#ff9900', color: '#cc7a00',
                            weight: 1, fillOpacity: 0.95 
                        }).bindTooltip(`${p.connector_type} • ${p.building_id} • L${(p.levels||[]).join(',')}`);
                    return null;
                },
                onEachFeature: (feature, layer) => {
                    allLayers.push(layer);
                }
            }).addTo(map);

            renderBuildingTabs();
            updateFloorFilterOptions();
            showStatus('Campus map loaded successfully!', 'success');
        })
        .catch(err => {
            console.error('Failed to load campus.geojson:', err);
            showStatus('Error loading campus data: ' + err.message, 'error');
        });
}

// Initialize on load
document.addEventListener('DOMContentLoaded', function() {
    initMap();
    loadCampusData();
    updateLanguage();
    
    // Close autocomplete when clicking outside
    document.addEventListener('click', function(e) {
        if (!e.target.closest('.control-input') && !e.target.closest('.autocomplete-dropdown')) {
            document.querySelectorAll('.autocomplete-dropdown').forEach(dd => dd.classList.remove('show'));
        }
    });
});

// Autocomplete functionality
function handleRoomInput(field, value) {
    const dropdown = document.getElementById(`${field}-autocomplete`);
    
    if (!campusData || !value || value.length < 1) {
        dropdown.classList.remove('show');
        return;
    }
    
    const rooms = campusData.features.filter(f => 
        f.properties.type === 'room' && 
        (f.properties.room_id?.toLowerCase().includes(value.toLowerCase()) ||
         f.properties.name?.toLowerCase().includes(value.toLowerCase()))
    ).slice(0, 10);
    
    if (rooms.length === 0) {
        dropdown.classList.remove('show');
        return;
    }
    
    dropdown.innerHTML = '';
    rooms.forEach(room => {
        const item = document.createElement('div');
        item.className = 'autocomplete-item';
        item.innerHTML = `
            <div style="font-weight: 600;">${room.properties.room_id}</div>
            ${room.properties.name ? `<div style="font-size: 0.8rem; color: var(--text-secondary);">${room.properties.name}</div>` : ''}
        `;
        item.onclick = () => {
            document.getElementById(`${field}Room`).value = room.properties.room_id;
            dropdown.classList.remove('show');
            if (field === 'from') selectionMode = 'to';
            else selectionMode = 'from';
            highlightSelectedRooms();
        };
        dropdown.appendChild(item);
    });
    
    dropdown.classList.add('show');
}

// Search functionality
function performSearch(query) {
    const container = document.getElementById('search-results-container');
    
    if (!campusData || !query || query.length < 2) {
        container.innerHTML = `
            <div class="action-subtitle" style="text-align: center; padding: 2rem; color: var(--text-secondary);">
                Start typing to search for locations
            </div>
        `;
        return;
    }
    
    const rooms = campusData.features.filter(f => 
        f.properties.type === 'room' && 
        (f.properties.room_id?.toLowerCase().includes(query.toLowerCase()) ||
         f.properties.name?.toLowerCase().includes(query.toLowerCase()) ||
         f.properties.building_id?.toLowerCase().includes(query.toLowerCase()))
    );
    
    if (rooms.length === 0) {
        container.innerHTML = `
            <div class="action-subtitle" style="text-align: center; padding: 2rem; color: var(--text-secondary);">
                No results found
            </div>
        `;
        return;
    }
    
    container.innerHTML = '';
    rooms.forEach(room => {
        const item = document.createElement('div');
        item.className = 'search-result-item';
        item.innerHTML = `
            <div style="font-weight: 600; font-size: 1rem;">${room.properties.room_id}</div>
            ${room.properties.name ? `<div style="font-size: 0.85rem; color: var(--text-secondary); margin-top: 0.25rem;">${room.properties.name}</div>` : ''}
            <div style="font-size: 0.75rem; color: var(--text-secondary); margin-top: 0.25rem;">
                ${room.properties.building_id} • Floor ${getFloor(room)}
            </div>
        `;
        item.onclick = () => {
            document.getElementById('fromRoom').value = room.properties.room_id;
            showPage('map-page');
            highlightSelectedRooms();
            
            // Zoom to room location
            const [lng, lat] = room.geometry.coordinates;
            map.setView([lat, lng], 19);
        };
        container.appendChild(item);
    });
}
