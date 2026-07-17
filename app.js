// Deaths in Custody Check — Client-side search app

(function() {
    'use strict';

    const SHARDS = 256;
    const DATA_DIR = 'data';

    // ── State ──
    let meta = null;
    let stateMap = {};         // state name -> {total, facilities, ...}
    let currentTab = 'name';
    let currentResults = [];
    let detailCache = {};      // record_id -> full record

    // ── DOM ──
    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => document.querySelectorAll(sel);

    const nameInput = $('#name-input');
    const facilityInput = $('#facility-input');
    const stateSelect = $('#state-select');
    const searchStatus = $('#search-status');
    const resultsDiv = $('#results');
    const detailDiv = $('#detail');
    const detailContent = $('#detail-content');
    const backBtn = $('#back-btn');
    const introDiv = $('#intro');
    const searchPanels = $$('.search-panel');
    const searchTabs = $$('.tab');

    // ── Init ──
    async function init() {
        // Load meta
        const resp = await fetch(`${DATA_DIR}/meta.json`);
        meta = await resp.json();

        // Load state index
        const sresp = await fetch(`${DATA_DIR}/states.json`);
        stateMap = await sresp.json();

        // Populate stats
        $('#stat-total').textContent = meta.total_records.toLocaleString();
        $('#stat-facilities').textContent = sumFacilities().toLocaleString();
        $('#stat-states').textContent = Object.keys(stateMap).length;

        // Populate state dropdown
        for (const [name, info] of Object.entries(stateMap)) {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = `${name} (${info.total.toLocaleString()})`;
            stateSelect.appendChild(opt);
        }

        // Tab switching
        searchTabs.forEach(tab => {
            tab.addEventListener('click', () => switchTab(tab.dataset.tab));
        });

        // Search inputs
        nameInput.addEventListener('input', debounce(searchByName, 250));
        facilityInput.addEventListener('input', debounce(searchByFacility, 250));
        stateSelect.addEventListener('change', browseState);

        backBtn.addEventListener('click', backToResults);
    }

    function sumFacilities() {
        let total = 0;
        for (const info of Object.values(stateMap)) {
            total += info.facility_count || 0;
        }
        return total;
    }

    // ── Tab switching ──
    function switchTab(tab) {
        currentTab = tab;
        searchTabs.forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
        searchPanels.forEach(p => {
            p.classList.toggle('active', p.id === `${tab}-search`);
        });
        if (tab === 'name') nameInput.focus();
        else if (tab === 'facility') facilityInput.focus();
        hideDetail();
        hideIntro(false);
    }

    // ── Name Search ──
    async function searchByName() {
        const q = nameInput.value.trim();
        if (q.length < 2) {
            resultsDiv.innerHTML = '';
            searchStatus.textContent = '';
            return;
        }
        searchStatus.textContent = 'Searching…';

        const letter = letterShard(q);
        let allResults = [];

        try {
            const resp = await fetch(`${DATA_DIR}/name_index_${letter}.json`);
            const entries = await resp.json();
            const qLower = q.toLowerCase();

            for (const e of entries) {
                if (e.sort_name.toLowerCase().includes(qLower) || e.full_name.toLowerCase().includes(qLower)) {
                    allResults.push(e);
                }
                if (allResults.length >= 200) break;
            }

            // Also search the "other" shard for special characters
            if (letter !== 'other') {
                try {
                    const resp2 = await fetch(`${DATA_DIR}/name_index_other.json`);
                    const entries2 = await resp2.json();
                    for (const e of entries2) {
                        if (e.sort_name.toLowerCase().includes(qLower) || e.full_name.toLowerCase().includes(qLower)) {
                            allResults.push(e);
                        }
                        if (allResults.length >= 200) break;
                    }
                } catch(e) {}
            }
        } catch(e) {
            searchStatus.textContent = 'No results found.';
            resultsDiv.innerHTML = '';
            return;
        }

        currentResults = allResults;
        renderResults(allResults, 'name');
    }

    // ── Facility Search ──
    async function searchByFacility() {
        const q = facilityInput.value.trim();
        if (q.length < 2) {
            resultsDiv.innerHTML = '';
            searchStatus.textContent = '';
            return;
        }
        searchStatus.textContent = 'Searching…';

        const letter = letterShard(q);
        let allResults = [];

        try {
            const resp = await fetch(`${DATA_DIR}/facility_index_${letter}.json`);
            const entries = await resp.json();
            const qLower = q.toLowerCase();

            for (const e of entries) {
                if (e.name.toLowerCase().includes(qLower)) {
                    allResults.push(e);
                }
                if (allResults.length >= 200) break;
            }
        } catch(e) {
            searchStatus.textContent = 'No facilities found.';
            resultsDiv.innerHTML = '';
            return;
        }

        currentResults = allResults;
        // For facility results, we show the facility + its record count
        renderFacilityResults(allResults, q);
    }

    // ── State Browse ──
    async function browseState() {
        const stateName = stateSelect.value;
        if (!stateName) {
            resultsDiv.innerHTML = '';
            searchStatus.textContent = '';
            return;
        }
        searchStatus.textContent = 'Loading…';

        const info = stateMap[stateName];
        if (!info) {
            searchStatus.textContent = 'No data for this state.';
            return;
        }

        // Load state detail
        try {
            const abbr = info.abbr;
            const resp = await fetch(`${DATA_DIR}/state_detail_${abbr}.json`);
            const records = await resp.json();
            currentResults = records;
            renderStateView(stateName, info, records);
        } catch(e) {
            searchStatus.textContent = `Error loading data for ${stateName}.`;
            resultsDiv.innerHTML = '';
        }
    }

    // ── Render Helpers ──
    function renderResults(results, mode) {
        hideIntro(true);
        hideDetail();
        searchStatus.textContent = results.length === 200
            ? `Showing ${results.length} results (capped). Add more letters to narrow.`
            : `Found ${results.length} result${results.length !== 1 ? 's' : ''}.`;

        if (!results.length) {
            resultsDiv.innerHTML = '<p class="no-results">No results found. Try a different search.</p>';
            return;
        }

        const html = results.map(r => `
            <div class="result-card" data-id="${r.record_id}">
                <div class="result-name">${esc(r.full_name) || 'Unknown'}</div>
                <div class="result-meta">
                    ${r.death_date ? `<span>${r.death_date}</span>` : ''}
                    ${r.facility ? `<span>${esc(r.facility)}</span>` : ''}
                    ${r.state ? `<span>${r.state}</span>` : ''}
                    ${r.cause ? `<span>${r.cause}</span>` : ''}
                    <span class="source-tag ${r.source}">${r.source === 'prison' ? 'State Prison' : 'Local Jail'}</span>
                </div>
            </div>
        `).join('');

        resultsDiv.innerHTML = html;

        // Click handlers
        resultsDiv.querySelectorAll('.result-card').forEach(card => {
            card.addEventListener('click', () => showDetail(card.dataset.id));
        });
    }

    function renderFacilityResults(facilities, query) {
        hideIntro(true);
        hideDetail();
        // Sort by record count desc
        facilities.sort((a,b) => b.total_records - a.total_records);

        searchStatus.textContent = `Found ${facilities.length} facilit${facilities.length !== 1 ? 'ies' : 'y'}.`;

        if (!facilities.length) {
            resultsDiv.innerHTML = '<p class="no-results">No facilities found. Try a different search.</p>';
            return;
        }

        const html = facilities.map(f => `
            <div class="result-card facility-card" data-facility="${escAttr(f.name)}">
                <div class="result-name">${esc(f.name)}</div>
                <div class="result-meta">
                    ${f.location ? `<span>${esc(f.location)}</span>` : ''}
                    ${f.state ? `<span>${f.state}</span>` : ''}
                    <span><strong>${f.total_records}</strong> death${f.total_records !== 1 ? 's' : ''}</span>
                    <span>${f.sources.map(s => s === 'prison' ? 'Prison' : 'Jail').join(', ')}</span>
                </div>
            </div>
        `).join('');

        resultsDiv.innerHTML = html;

        resultsDiv.querySelectorAll('.facility-card').forEach(card => {
            card.addEventListener('click', async () => {
                await showFacilityDetail(card.dataset.facility);
            });
        });
    }

    function renderStateView(stateName, info, records) {
        hideIntro(true);
        hideDetail();

        const prisonCount = info.by_source.prison || 0;
        const jailCount = info.by_source.jail || 0;

        let html = `<div class="state-header">
            <h2>${stateName}</h2>
            <div class="state-stats">
                <div class="stat-card small">
                    <div class="stat-number">${info.total.toLocaleString()}</div>
                    <div class="stat-label">Total Deaths</div>
                </div>
                <div class="stat-card small">
                    <div class="stat-number">${prisonCount.toLocaleString()}</div>
                    <div class="stat-label">In Prisons</div>
                </div>
                <div class="stat-card small">
                    <div class="stat-number">${jailCount.toLocaleString()}</div>
                    <div class="stat-label">In Jails</div>
                </div>
                <div class="stat-card small">
                    <div class="stat-number">${info.facility_count}</div>
                    <div class="stat-label">Facilities</div>
                </div>
            </div>`;

        if (info.years && info.years.length) {
            html += `<div class="state-years">Years covered: ${info.years.join(', ')}</div>`;
        }

        html += '</div>';

        html += '<h3>Individual Records</h3>';

        if (!records.length) {
            html += '<p class="no-results">No individual records available.</p>';
        } else {
            html += records.map(r => `
                <div class="result-card" data-id="${r.record_id}">
                    <div class="result-name">${esc(r.full_name) || 'Unknown'}</div>
                    <div class="result-meta">
                        ${r.death_date ? `<span>${r.death_date}</span>` : ''}
                        ${r.facility ? `<span>${esc(r.facility)}</span>` : ''}
                        ${r.cause ? `<span>${r.cause}</span>` : ''}
                        <span class="source-tag ${r.source}">${r.source === 'prison' ? 'Prison' : 'Jail'}</span>
                    </div>
                </div>
            `).join('');
        }

        resultsDiv.innerHTML = html;

        resultsDiv.querySelectorAll('.result-card').forEach(card => {
            card.addEventListener('click', () => showDetail(card.dataset.id));
        });
    }

    // ── Detail View ──
    async function showDetail(recordId) {
        // Check cache
        if (!detailCache[recordId]) {
            const sk = md5Shard(recordId);
            try {
                const resp = await fetch(`${DATA_DIR}/detail_${String(sk).padStart(3,'0')}.json`);
                const records = await resp.json();
                for (const r of records) {
                    detailCache[r.record_id] = r;
                }
            } catch(e) {
                detailContent.innerHTML = '<p>Error loading record details.</p>';
                showDetailView();
                return;
            }
        }

        const rec = detailCache[recordId];
        if (!rec) {
            detailContent.innerHTML = '<p>Record not found.</p>';
            showDetailView();
            return;
        }

        renderDetail(rec);
        showDetailView();
    }

    async function showFacilityDetail(facilityName) {
        const sk = md5Shard(facilityName);
        let rids = null;
        try {
            const resp = await fetch(`${DATA_DIR}/facility_detail_${String(sk).padStart(3,'0')}.json`);
            const map = await resp.json();
            rids = map[facilityName] || [];
        } catch(e) {
            detailContent.innerHTML = '<p>Error loading facility details.</p>';
            showDetailView();
            return;
        }

        if (!rids.length) {
            detailContent.innerHTML = '<p>No records found for this facility.</p>';
            showDetailView();
            return;
        }

        // Load records for these IDs
        const loaded = [];
        for (const rid of rids) {
            if (detailCache[rid]) {
                loaded.push(detailCache[rid]);
            } else {
                const sk2 = md5Shard(rid);
                try {
                    const resp = await fetch(`${DATA_DIR}/detail_${String(sk2).padStart(3,'0')}.json`);
                    const records = await resp.json();
                    for (const r of records) {
                        detailCache[r.record_id] = r;
                    }
                    if (detailCache[rid]) loaded.push(detailCache[rid]);
                } catch(e) {}
            }
        }

        // Sort by death date desc
        loaded.sort((a,b) => (b.death_date || '').localeCompare(a.death_date || ''));

        // Render facility header + records
        let html = `<div class="facility-detail-header">
            <h2>${esc(facilityName)}</h2>
            <p>${loaded.length} death${loaded.length !== 1 ? 's' : ''} recorded</p>`;

        const causes = {};
        for (const r of loaded) {
            if (r.cause) causes[r.cause] = (causes[r.cause] || 0) + 1;
        }
        if (Object.keys(causes).length) {
            html += '<div class="cause-inline">';
            for (const [cause, count] of Object.entries(causes).sort((a,b)=>b[1]-a[1])) {
                html += `<span class="cause-chip">${cause}: ${count}</span>`;
            }
            html += '</div>';
        }
        html += '</div>';

        html += loaded.map(r => `
            <div class="result-card" data-id="${r.record_id}">
                <div class="result-name">${esc(r.full_name) || 'Unknown'}</div>
                <div class="result-meta">
                    ${r.death_date ? `<span>${r.death_date}</span>` : ''}
                    ${r.cause ? `<span>${r.cause}</span>` : ''}
                    ${r.state ? `<span>${r.state}</span>` : ''}
                    <span class="source-tag ${r.source}">${r.source === 'prison' ? 'Prison' : 'Jail'}</span>
                </div>
            </div>
        `).join('');

        detailContent.innerHTML = html;
        showDetailView();

        // Click handlers for nested records
        detailContent.querySelectorAll('.result-card').forEach(card => {
            card.addEventListener('click', () => showDetail(card.dataset.id));
        });
    }

    function renderDetail(rec) {
        const sections = [];

        // Header
        let header = `<h2>${esc(rec.full_name) || 'Unknown'}</h2>`;
        header += '<div class="detail-tags">';
        if (rec.source) header += `<span class="source-tag big ${rec.source}">${rec.source === 'prison' ? 'State Prison' : 'Local Jail'}</span>`;
        if (rec.gender) header += `<span>${rec.gender}</span>`;
        if (rec.race) header += `<span>${rec.race}</span>`;
        header += '</div>';
        sections.push(header);

        // Basic info
        let basic = '<div class="detail-section"><h3>Basic Information</h3><div class="detail-grid">';
        addKV(basic, 'Date of Death', rec.death_date);
        addKV(basic, 'Date of Birth', rec.dob);
        addKV(basic, 'State', rec.state);
        addKV(basic, 'Facility', rec.facility);
        addKV(basic, 'Facility Location', rec.facility_location);
        addKV(basic, 'Admission Date', rec.admit_date);
        basic += '</div></div>';
        sections.push(basic);

        // Cause and circumstances
        let cause = '<div class="detail-section"><h3>Cause and Circumstances</h3><div class="detail-grid">';
        addKV(cause, 'Cause of Death', rec.cause);
        addKV(cause, 'Death Location', rec.death_location);
        addKV(cause, 'Death Location (Other)', rec.death_location_other);
        addKV(cause, 'Place of Incident', rec.place_of_incident);
        addKV(cause, 'Time of Incident', rec.time_of_incident);
        addKV(cause, 'Place Detail', rec.place_detail);
        addKV(cause, 'Cause Evaluated', rec.evaluate_cause);
        addKV(cause, 'Pre-existing Condition', rec.pre_existing_condition);
        addKV(cause, 'Mental Health Stay', rec.mental_stay);
        cause += '</div></div>';
        sections.push(cause);

        // Offenses
        let offenses = '<div class="detail-section"><h3>Current Offense(s)</h3><ul>';
        let anyOffense = false;
        for (let i = 1; i <= 5; i++) {
            const o = rec[`offense${i}`];
            if (o) {
                offenses += `<li>${esc(o)}</li>`;
                anyOffense = true;
            }
        }
        if (!anyOffense) offenses += '<li class="na">Not recorded</li>';
        if (rec.legal_status) offenses += `<li class="legal-status">Legal status: ${rec.legal_status}${rec.legal_status_other ? ' — ' + rec.legal_status_other : ''}</li>`;
        if (rec.ice_custody || rec.marshals_custody || rec.other_custody) {
            offenses += '<li class="legal-status">';
            if (rec.ice_custody) offenses += `ICE: ${rec.ice_custody}. `;
            if (rec.marshals_custody) offenses += `Marshals: ${rec.marshals_custody}. `;
            if (rec.other_custody) offenses += `Other: ${rec.other_custody}.`;
            offenses += '</li>';
        }
        offenses += '</ul></div>';
        sections.push(offense);

        // Narrative
        if (rec.narrative) {
            let narr = '<div class="detail-section"><h3>Detail</h3>';
            narr += `<div class="narrative">${esc(rec.narrative)}</div>`;
            narr += '</div>';
            sections.push(narr);
        }

        detailContent.innerHTML = sections.join('');
    }

    function addKV(html, label, value) {
        if (!value && value !== 0) return;
        html += `<div class="kv"><span class="kv-label">${label}</span><span class="kv-value">${esc(String(value))}</span></div>`;
    }

    // ── View transitions ──
    function showDetailView() {
        resultsDiv.classList.add('hidden');
        detailDiv.classList.remove('hidden');
        scrollToTop();
    }

    function backToResults() {
        detailDiv.classList.add('hidden');
        resultsDiv.classList.remove('hidden');
        scrollToTop();
    }

    function hideDetail() {
        detailDiv.classList.add('hidden');
        resultsDiv.classList.remove('hidden');
    }

    function hideIntro(force) {
        if (force || (currentTab === 'name' && nameInput.value.trim().length >= 2)
                 || (currentTab === 'facility' && facilityInput.value.trim().length >= 2)
                 || (currentTab === 'state' && stateSelect.value)) {
            introDiv.classList.add('hidden');
        } else {
            introDiv.classList.remove('hidden');
        }
    }

    function scrollToTop() {
        window.scrollTo({top: 0, behavior: 'smooth'});
    }

    // ── Utilities ──
    function letterShard(str) {
        const c = str.trim()[0];
        if (c && c >= 'A' && c <= 'Z') return c;
        if (c && c >= 'a' && c <= 'z') return c.toUpperCase();
        return 'other';
    }

    function md5Shard(key) {
        // Simple hash for deterministic sharding (must match pipeline)
        // We use a simple string hashCode modulo SHARDS, but the pipeline uses MD5.
        // For client, we need to find the shard. We use a binary search over known records
        // approach: the pipeline uses hashlib.md5(key).hexdigest() → int(hex,16) % 256
        // We can't do MD5 in the browser easily, but we can compute it.
        // Actually, the detail shards map all records — we just need to find which shard a record is in.
        // Since we can't MD5 easily client-side, we use a different approach:
        // We use a small index to map record_ids to shard numbers.
        // But that's heavy. Alternative: compute MD5 via Web Crypto.
        // Simpler alternative: pre-compute a record-id → shard map and load it.
        // Even simpler: since the pipeline uses hashlib.md5, and we can't replicate easily,
        // we'll use a simple hash. BUT the pipeline shards with MD5, so matching is needed.

        // Strategy: The shard on disk uses MD5 of record_id. We need a JS implementation.
        // Easiest: use a small hash that we pre-baked. But that's circular.
        // Actually: we can just load ALL detail shards? Too many. 256 shards.

        // Best approach: compute MD5 in JS. We'll use a lightweight implementation.
        // Or: load a small index file that maps record_id → shard.
        // For now, use the spark-md5 approach or a simple embedded implementation:

        // Simple MD5 implementation for the browser
        return md5mod(key, SHARDS);
    }

    // Minimal MD5 modulo for browser (matches Python hashlib.md5().hexdigest())
    function md5mod(str, mod) {
        // Use a fast hash as fallback since we can't import a full MD5 library
        // Actually, we built detail shards with MD5 of record_id → shard number.
        // We need the same mapping. Let's use the same algorithm:
        // Python: int(hashlib.md5(key.encode()).hexdigest(), 16) % 256

        // Pure JS MD5 implementation (RFC 1321)
        function md5(string) {
            function rotateLeft(lValue, iShiftBits) {
                return (lValue << iShiftBits) | (lValue >>> (32 - iShiftBits));
            }
            function addUnsigned(lX, lY) {
                var lX4, lY4, lX8, lY8, lResult;
                lX8 = (lX & 0x80000000);
                lY8 = (lY & 0x80000000);
                lX4 = (lX & 0x40000000);
                lY4 = (lY & 0x40000000);
                lResult = (lX & 0x3FFFFFFF) + (lY & 0x3FFFFFFF);
                if (lX4 & lY4) {
                    return (lResult ^ 0x80000000 ^ lX8 ^ lY8);
                }
                if (lX4 | lY4) {
                    if (lResult & 0x40000000) {
                        return (lResult ^ 0xC0000000 ^ lX8 ^ lY8);
                    } else {
                        return (lResult ^ 0x40000000 ^ lX8 ^ lY8);
                    }
                } else {
                    return (lResult ^ lX8 ^ lY8);
                }
            }
            function F(x, y, z) { return (x & y) | ((~x) & z); }
            function G(x, y, z) { return (x & z) | (y & (~z)); }
            function H(x, y, z) { return (x ^ y ^ z); }
            function I(x, y, z) { return (y ^ (x | (~z))); }
            function FF(a, b, c, d, x, s, ac) {
                a = addUnsigned(a, addUnsigned(addUnsigned(F(b, c, d), x), ac));
                return addUnsigned(rotateLeft(a, s), b);
            }
            function GG(a, b, c, d, x, s, ac) {
                a = addUnsigned(a, addUnsigned(addUnsigned(G(b, c, d), x), ac));
                return addUnsigned(rotateLeft(a, s), b);
            }
            function HH(a, b, c, d, x, s, ac) {
                a = addUnsigned(a, addUnsigned(addUnsigned(H(b, c, d), x), ac));
                return addUnsigned(rotateLeft(a, s), b);
            }
            function II(a, b, c, d, x, s, ac) {
                a = addUnsigned(a, addUnsigned(addUnsigned(I(b, c, d), x), ac));
                return addUnsigned(rotateLeft(a, s), b);
            }
            function convertToWordArray(string) {
                var lWordCount;
                var lMessageLength = string.length;
                var lNumberOfWords_temp1 = lMessageLength + 8;
                var lNumberOfWords_temp2 = (lNumberOfWords_temp1 - (lNumberOfWords_temp1 % 64)) / 64;
                var lNumberOfWords = (lNumberOfWords_temp2 + 1) * 16;
                var lWordArray = Array(lNumberOfWords - 1);
                var lBytePosition = 0;
                var lByteCount = 0;
                while (lByteCount < lMessageLength) {
                    lWordCount = (lByteCount - (lByteCount % 4)) / 4;
                    lBytePosition = (lByteCount % 4) * 8;
                    lWordArray[lWordCount] = (lWordArray[lWordCount] | (string.charCodeAt(lByteCount) << lBytePosition));
                    lByteCount++;
                }
                lWordCount = (lByteCount - (lByteCount % 4)) / 4;
                lBytePosition = (lByteCount % 4) * 8;
                lWordArray[lWordCount] = lWordArray[lWordCount] | (0x80 << lBytePosition);
                lWordArray[lNumberOfWords - 2] = lMessageLength << 3;
                lWordArray[lNumberOfWords - 1] = lMessageLength >>> 29;
                return lWordArray;
            }
            function wordToHex(lValue) {
                var WordToHexValue = "", WordToHexValue_temp = "", lByte, lCount;
                for (lCount = 0; lCount <= 3; lCount++) {
                    lByte = (lValue >>> (lCount * 8)) & 255;
                    WordToHexValue_temp = "0" + lByte.toString(16);
                    WordToHexValue = WordToHexValue + WordToHexValue_temp.substr(WordToHexValue_temp.length - 2, 2);
                }
                return WordToHexValue;
            }

            var x = Array();
            var k, AA, BB, CC, DD, a, b, c, d;
            var S11 = 7, S12 = 12, S13 = 17, S14 = 22;
            var S21 = 5, S22 = 9, S23 = 14, S24 = 20;
            var S31 = 4, S32 = 11, S33 = 16, S34 = 23;
            var S41 = 6, S42 = 10, S43 = 15, S44 = 21;

            string = unescape(encodeURIComponent(string));
            x = convertToWordArray(string);
            a = 0x67452301; b = 0xEFCDAB89; c = 0x98BADCFE; d = 0x10325476;

            for (k = 0; k < x.length; k += 16) {
                AA = a; BB = b; CC = c; DD = d;
                a = FF(a, b, c, d, x[k], S11, 0xD76AA478);
                d = FF(d, a, b, c, x[k+1], S12, 0xE8C7B756);
                c = FF(c, d, a, b, x[k+2], S13, 0x242070DB);
                b = FF(b, c, d, a, x[k+3], S14, 0xC1BDCEEE);
                a = FF(a, b, c, d, x[k+4], S11, 0xF57C0FAF);
                d = FF(d, a, b, c, x[k+5], S12, 0x4787C62A);
                c = FF(c, d, a, b, x[k+6], S13, 0xA8304613);
                b = FF(b, c, d, a, x[k+7], S14, 0xFD469501);
                a = FF(a, b, c, d, x[k+8], S11, 0x698098D8);
                d = FF(d, a, b, c, x[k+9], S12, 0x8B44F7AF);
                c = FF(c, d, a, b, x[k+10], S13, 0xFFFF5BB1);
                b = FF(b, c, d, a, x[k+11], S14, 0x895CD7BE);
                a = FF(a, b, c, d, x[k+12], S11, 0x6B901122);
                d = FF(d, a, b, c, x[k+13], S12, 0xFD987193);
                c = FF(c, d, a, b, x[k+14], S13, 0xA679438E);
                b = FF(b, c, d, a, x[k+15], S14, 0x49B40821);
                a = GG(a, b, c, d, x[k+1], S21, 0xF61E2562);
                d = GG(d, a, b, c, x[k+6], S22, 0xC040B340);
                c = GG(c, d, a, b, x[k+11], S23, 0x265E5A51);
                b = GG(b, c, d, a, x[k], S24, 0xE9B6C7AA);
                a = GG(a, b, c, d, x[k+5], S21, 0xD62F105D);
                d = GG(d, a, b, c, x[k+10], S22, 0x2441453);
                c = GG(c, d, a, b, x[k+15], S23, 0xD8A1E681);
                b = GG(b, c, d, a, x[k+4], S24, 0xE7D3FBC8);
                a = GG(a, b, c, d, x[k+9], S21, 0x21E1CDE6);
                d = GG(d, a, b, c, x[k+14], S22, 0xC33707D6);
                c = GG(c, d, a, b, x[k+3], S23, 0xF4D50D87);
                b = GG(b, c, d, a, x[k+8], S24, 0x455A14ED);
                a = GG(a, b, c, d, x[k+13], S21, 0xA9E3E905);
                d = GG(d, a, b, c, x[k+2], S22, 0xFCEFA3F8);
                c = GG(c, d, a, b, x[k+7], S23, 0x676F02D9);
                b = GG(b, c, d, a, x[k+12], S24, 0x8D2A4C8A);
                a = HH(a, b, c, d, x[k+5], S31, 0xFFFA3942);
                d = HH(d, a, b, c, x[k+8], S32, 0x8771F681);
                c = HH(c, d, a, b, x[k+11], S33, 0x6D9D6122);
                b = HH(b, c, d, a, x[k+14], S34, 0xFDE5380C);
                a = HH(a, b, c, d, x[k+1], S31, 0xA4BEEA44);
                d = HH(d, a, b, c, x[k+4], S32, 0x4BDECFA9);
                c = HH(c, d, a, b, x[k+7], S33, 0xF6BB4B60);
                b = HH(b, c, d, a, x[k+10], S34, 0xBEBFBC70);
                a = HH(a, b, c, d, x[k+13], S31, 0x289B7EC6);
                d = HH(d, a, b, c, x[k], S32, 0xEAA127FA);
                c = HH(c, d, a, b, x[k+3], S33, 0xD4EF3085);
                b = HH(b, c, d, a, x[k+6], S34, 0x4881D05);
                a = HH(a, b, c, d, x[k+9], S31, 0xD9D4D039);
                d = HH(d, a, b, c, x[k+12], S32, 0xE6DB99E5);
                c = HH(c, d, a, b, x[k+15], S33, 0x1FA27CF8);
                b = HH(b, c, d, a, x[k+2], S34, 0xC4AC5665);
                a = II(a, b, c, d, x[k], S41, 0xF4292244);
                d = II(d, a, b, c, x[k+7], S42, 0x432AFF97);
                c = II(c, d, a, b, x[k+14], S43, 0xAB9423A7);
                b = II(b, c, d, a, x[k+5], S44, 0xFC93A039);
                a = II(a, b, c, d, x[k+12], S41, 0x655B59C3);
                d = II(d, a, b, c, x[k+3], S42, 0x8F0CCC92);
                c = II(c, d, a, b, x[k+10], S43, 0xFFEFF47D);
                b = II(b, c, d, a, x[k+1], S44, 0x85845DD1);
                a = II(a, b, c, d, x[k+8], S41, 0x6FA87E4F);
                d = II(d, a, b, c, x[k+15], S42, 0xFE2CE6E0);
                c = II(c, d, a, b, x[k+6], S43, 0xA3014314);
                b = II(b, c, d, a, x[k+13], S44, 0x4E0811A1);
                a = II(a, b, c, d, x[k+4], S41, 0xF7537E82);
                d = II(d, a, b, c, x[k+11], S42, 0xBD3AF235);
                c = II(c, d, a, b, x[k+2], S43, 0x2AD7D2BB);
                b = II(b, c, d, a, x[k+9], S44, 0xEB86D391);
                a = addUnsigned(a, AA);
                b = addUnsigned(b, BB);
                c = addUnsigned(c, CC);
                d = addUnsigned(d, DD);
            }
            return (wordToHex(a) + wordToHex(b) + wordToHex(c) + wordToHex(d)).toLowerCase();
        }

        const hex = md5(str);
        // parseInt overflows on 128-bit hex; last 2 chars = value % 256
        const lastByte = parseInt(hex.slice(-2), 16);
        return lastByte % mod;
    }

    function esc(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    function escAttr(str) {
        return str.replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function debounce(fn, delay) {
        let timer;
        return function(...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), delay);
        };
    }

    // ── Start ──
    init();
})();
