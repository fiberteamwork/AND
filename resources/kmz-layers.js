(function (global) {
    'use strict';

    const kmzFiles = [
        { file: 'BACKBONE_HIFI.kmz', title: 'BACKBONE HIFI' },
        { file: 'FEEDER_HIFI.kmz', title: 'FEEDER HIFI' },
        { file: 'FEEDER_ORBIT2.kmz', title: 'FEEDER ORBIT2' },
        { file: 'FIBERISASI.kmz', title: 'FIBERISASI' },
        { file: 'Revitalisasi_BB_Ring_Metro.kmz', title: 'Revitalisasi BB Ring Metro' }
    ];
    const hiddenProperties = new Set(['city', 'district', 'ward']);

    global.wms_layers = [];
    global.popupLayers = [];
    global.lyr_googleroadmap_0 = new ol.layer.Tile({
        source: new ol.source.XYZ({
            attributions: ' ',
            url: 'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}'
        })
    });
    global.layersList = [global.lyr_googleroadmap_0];

    let loadPromise;

    function findKmlEntry(buffer) {
        const bytes = new Uint8Array(buffer);
        const view = new DataView(buffer);
        const minDirectoryOffset = Math.max(0, bytes.length - 66000);
        let directoryEnd = -1;

        for (let i = bytes.length - 22; i >= minDirectoryOffset; i--) {
            if (view.getUint32(i, true) === 0x06054b50) {
                directoryEnd = i;
                break;
            }
        }
        if (directoryEnd < 0) throw new Error('Arsip KMZ tidak memiliki direktori ZIP yang valid.');

        const entryCount = view.getUint16(directoryEnd + 10, true);
        let offset = view.getUint32(directoryEnd + 16, true);
        const decoder = new TextDecoder();

        for (let i = 0; i < entryCount; i++) {
            if (view.getUint32(offset, true) !== 0x02014b50) {
                throw new Error('Direktori ZIP KMZ tidak valid.');
            }
            const method = view.getUint16(offset + 10, true);
            const compressedSize = view.getUint32(offset + 20, true);
            const nameLength = view.getUint16(offset + 28, true);
            const extraLength = view.getUint16(offset + 30, true);
            const commentLength = view.getUint16(offset + 32, true);
            const localOffset = view.getUint32(offset + 42, true);
            const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));

            if (name.toLowerCase().endsWith('.kml')) {
                return { method, compressedSize, localOffset };
            }
            offset += 46 + nameLength + extraLength + commentLength;
        }
        throw new Error('Arsip KMZ tidak berisi file KML.');
    }

    async function readKml(buffer) {
        const bytes = new Uint8Array(buffer);
        const view = new DataView(buffer);
        const entry = findKmlEntry(buffer);
        const localOffset = entry.localOffset;

        if (view.getUint32(localOffset, true) !== 0x04034b50) {
            throw new Error('Header file KML di dalam KMZ tidak valid.');
        }
        const nameLength = view.getUint16(localOffset + 26, true);
        const extraLength = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + nameLength + extraLength;
        const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);
        let content;

        if (entry.method === 0) {
            content = compressed;
        } else if (entry.method === 8) {
            if (typeof DecompressionStream === 'undefined') {
                throw new Error('Browser tidak mendukung pembacaan arsip KMZ terkompresi.');
            }
            const stream = new Blob([compressed])
                .stream()
                .pipeThrough(new DecompressionStream('deflate-raw'));
            content = new Uint8Array(await new Response(stream).arrayBuffer());
        } else {
            throw new Error(`Metode kompresi KMZ tidak didukung: ${entry.method}.`);
        }

        return new TextDecoder('utf-8').decode(content);
    }

    function plainText(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/\s+/g, ' ').trim();
    }

    function getDescriptionRows(value) {
        const description = String(value || '').trim();
        if (!description) return [];

        const containsHtml = /<\/?(?:table|tr|td|th|div|p|br|pre|span|b|strong|style|a)\b/i.test(description);
        const parsed = containsHtml
            ? new DOMParser().parseFromString(description, 'text/html')
            : null;
        if (parsed) {
            parsed.querySelectorAll('style, script').forEach(element => element.remove());
            const tableRows = Array.from(parsed.querySelectorAll('tr'));
            if (tableRows.length > 0) {
                return tableRows.map(row => {
                    const cells = Array.from(row.children).filter(cell =>
                        cell.tagName === 'TD' || cell.tagName === 'TH'
                    );
                    if (cells.length < 2) return null;
                    const label = plainText(cells[0].textContent).replace(/[:：]\s*$/, '');
                    const detail = cells.slice(1).map(cell => plainText(cell.textContent)).filter(Boolean).join(' ');
                    return label && detail && !hiddenProperties.has(label.toLowerCase())
                        ? [label, detail]
                        : null;
                }).filter(Boolean);
            }
        }

        const text = parsed ? parsed.body.textContent : description;
        const rows = [];
        const notes = [];
        String(text || '').split(/\r?\n/).forEach(line => {
            const value = line.trim();
            if (!value) return;

            const tabIndex = value.indexOf('\t');
            const separator = tabIndex >= 0 ? tabIndex : value.search(/[:：]/);
            if (separator >= 0) {
                const label = value.slice(0, separator).trim().replace(/[:：]\s*$/, '');
                const detail = value.slice(separator + 1).replace(/^[\t :：]+/, '').trim();
                if (!label) {
                    if (detail) notes.push(detail);
                } else if (detail && !hiddenProperties.has(label.toLowerCase())) {
                    rows.push([label, detail]);
                }
                return;
            }
            notes.push(value);
        });

        if (notes.length > 0) rows.push(['Keterangan', notes.join('\n')]);
        if (rows.length > 0) return rows;
        const fallback = plainText(text);
        return fallback ? [['Keterangan', fallback]] : [];
    }

    function removeAdministrativePopupFields() {
        const popup = document.getElementById('popup');
        const content = document.getElementById('popup-content');
        if (!popup || !content) return;

        let removedField = false;
        content.querySelectorAll('tr').forEach(row => {
            const label = row.querySelector('th, strong');
            const fieldName = label && label.textContent.trim().toLowerCase();
            if (fieldName && hiddenProperties.has(fieldName)) {
                row.remove();
                removedField = true;
            }
        });
        if (removedField && !content.querySelector('tr')) {
            popup.style.display = 'none';
            if (global.overlayPopup) global.overlayPopup.setPosition(undefined);
            global.popupContent = '';
        }
    }

    function showFeatureDetails(event) {
        let selected = null;
        map.forEachFeatureAtPixel(event.pixel, (feature, layer) => {
            if (layer && layer.get('kmzLayer')) {
                selected = { feature, layer };
                return true;
            }
            return undefined;
        }, {
            hitTolerance: 8,
            layerFilter: layer => layer.get('kmzLayer') === true
        });
        if (!selected) {
            removeAdministrativePopupFields();
            return;
        }
        if (!global.overlayPopup) return;

        const popup = document.getElementById('popup');
        const content = document.getElementById('popup-content');
        if (!popup || !content) return;

        const feature = selected.feature;
        const properties = feature.getProperties();
        const heading = document.createElement('strong');
        heading.textContent = plainText(properties.name) || selected.layer.get('title');
        content.textContent = '';
        content.appendChild(heading);

        const details = getDescriptionRows(properties.description);
        const seenLabels = new Set(details.map(([label]) => label.toLowerCase().replace(/[\s_]+/g, '')));
        Object.entries(properties).forEach(([key, value]) => {
            const normalizedKey = key.toLowerCase();
            const label = key.replace(/_/g, ' ').trim();
            const normalizedLabel = label.toLowerCase().replace(/[\s_]+/g, '');
            if (
                ['geometry', 'name', 'description', 'styleurl', 'visibility', 'open',
                    'com_exlyo_mapmarker_piniconcode', 'com_exlyo_mapmarker_customfields'].includes(normalizedKey) ||
                hiddenProperties.has(normalizedKey) ||
                !(typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') ||
                !String(value).trim() ||
                seenLabels.has(normalizedLabel)
            ) return;
            details.push([label, plainText(value)]);
            seenLabels.add(normalizedLabel);
        });
        if (details.length) {
            const list = document.createElement('dl');
            list.style.margin = '8px 0 0';
            details.forEach(([label, value]) => {
                const term = document.createElement('dt');
                term.textContent = label;
                const detail = document.createElement('dd');
                detail.textContent = value;
                detail.style.margin = '0 0 6px';
                detail.style.whiteSpace = 'pre-line';
                list.append(term, detail);
            });
            content.appendChild(list);
        }

        popup.style.display = 'block';
        global.overlayPopup.setPosition(event.coordinate);
    }

    async function loadKmzLayers() {
        if (loadPromise) return loadPromise;

        const loadingMessage = document.getElementById('map-loading-message');
        if (loadingMessage) loadingMessage.textContent = 'Memuat layer jaringan dari file KMZ...';

        loadPromise = Promise.all(kmzFiles.map(async item => {
            const response = await fetch(`layers/${item.file}`);
            if (!response.ok) {
                throw new Error(`Gagal memuat ${item.file} (HTTP ${response.status}).`);
            }
            const kml = await readKml(await response.arrayBuffer());
            const features = new ol.format.KML({ showPointNames: false }).readFeatures(kml, {
                featureProjection: map.getView().getProjection()
            });
            if (features.length === 0) {
                throw new Error(`${item.file} tidak berisi fitur peta.`);
            }
            return { ...item, features };
        })).then(layers => {
            layers.forEach(item => {
                map.addLayer(new ol.layer.Vector({
                    title: item.title,
                    visible: true,
                    interactive: false,
                    kmzLayer: true,
                    source: new ol.source.Vector({ features: item.features })
                }));
            });
            if (!map._kmzFeatureDetailsBound) {
                map.on('singleclick', showFeatureDetails);
                map._kmzFeatureDetailsBound = true;
            }

            if (typeof LayerSwitcher === 'function' &&
                !map.getControls().getArray().some(control => control instanceof LayerSwitcher)) {
                map.addControl(new LayerSwitcher({
                    activationMode: 'click',
                    tipLabel: 'Lapisan peta'
                }));
            }
            return layers.length;
        }).catch(error => {
            loadPromise = null;
            throw error;
        });

        return loadPromise;
    }

    global.loadKmzLayers = loadKmzLayers;
})(window);
