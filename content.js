(function() {
	const RANKING_PATH_RE = /^\/contest\/((?:bi)?weekly-contest)-(\d+)\/ranking(?:\/|$)/;
	const PROFILE_URL_REGEX = /^\/u\/(?!settings$)([\w-]+)\/?.*$/;
	const STAR_ATTRIBUTE = 'data-friend-star';

	// How often a ranking tab re-crawls (each crawl = ~500 requests; keep it gentle to avoid 429s)
	const CRAWL_INTERVAL_MS = 5 * 60 * 1000;

	let crawlIntervalId = null;

	// Track what we hide/create so we can undo it
	let TOGGLE_STATE = {
		rankHidden: [],     // original rank cells hidden
		rankAdded: [],      // friend rank cells added
		rowsHidden: [],     // original name rows hidden
		rowsAdded: [],      // friend rows added
		paginationCtrl: null
	};

	// ── SCHEDULE PERIODIC CRAWL ──
	function schedulePeriodicCrawl() {
		const match = location.pathname.match(RANKING_PATH_RE);
		if (!match) return;
		if (crawlIntervalId) return;
		crawlContestRankings();
		crawlIntervalId = setInterval(crawlContestRankings, CRAWL_INTERVAL_MS);
	}

	// ── LAYOUT DETECTION ──
	// LeetCode currently serves two ranking-page layouts:
	//   LEGACY : a [Global][LLM] tab group (role="tablist") sitting next to the participants / AK stats.
	//            Older contests still render this.
	//   MODERN : the LLM section was removed, so there is NO tab group anymore – only the stats block.
	// We detect which one we are on and mount the Friends control accordingly.
	const TOGGLE_ID = 'lcf-toggle';               // modern: our Global | Friends switch
	const LEGACY_FRIENDS_ID = 'friends-tab-btn';  // legacy: injected Friends tab
	const ALT_ROW_BG = 'rgba(127,127,127,0.10)';  // zebra striping that works on light + dark themes
	const DETECT_TIMEOUT_MS = 8000;
	const FALLBACK_AFTER_MS = 3000;
	const INIT_RETRY_COOLDOWN_MS = 30000;

	let initInFlight = false;
	let lastInitFailAt = 0;

	function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

	function isRankingPath() {
		return RANKING_PATH_RE.test(location.pathname);
	}

	function getContestKey() {
		const m = location.pathname.match(RANKING_PATH_RE);
		return m ? `${m[1]}-${m[2]}` : null;
	}

	function xpathFirst(xpath) {
		return document.evaluate(xpath, document, null,
			XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
	}

	// Legacy "Global" tab button (never match our own modern toggle button)
	function findLegacyGlobalButton() {
		return xpathFirst("//button[.//text()='Global' and not(contains(@class,'lcf-tab'))]");
	}

	// The "<users icon> 29,074 | 1,759 AK!" block that exists in BOTH layouts.
	// We locate it via the users icon, then climb to the smallest ancestor that also holds the AK text.
	function findStatsBlock() {
		const icon = document.querySelector('svg.fa-user-group');
		if (!icon) return null;
		let node = icon;
		while (node && node !== document.body) {
			const txt = node.textContent || '';
			if (/AK!/.test(txt) && txt.length < 120) return node;
			node = node.parentElement;
		}
		// AK text not present (e.g. 0 AK) → stats block is 3 levels above the icon
		const guess = icon.parentElement?.parentElement?.parentElement;
		return guess && guess.parentElement ? guess : null;
	}

	// The ranking table block ("Rank" column + scrollable columns). Used only as a last-resort anchor.
	function findRankTableBlock() {
		const rankDiv = xpathFirst("//div[text()='Rank']");
		return rankDiv?.parentElement?.parentElement?.parentElement || null;
	}

	async function detectLayout() {
		const start = Date.now();
		while (Date.now() - start < DETECT_TIMEOUT_MS) {
			// Both layouts have the stats block; whether a tab group sits in the same row tells them apart.
			const stats = findStatsBlock();
			if (stats) {
				const tablist = stats.parentElement?.querySelector('[role="tablist"]');
				if (!tablist) return { type: 'modern', anchor: stats };                 // 2) Modern
				const btns = Array.from(tablist.querySelectorAll('button'));          // 1) Legacy
				const globalBtn = btns.find(b => b.textContent.trim() === 'Global') || btns[0];
				if (globalBtn) return { type: 'legacy', globalBtn };
			} else {
				const globalBtn = findLegacyGlobalButton();                            // legacy w/o recognisable stats
				if (globalBtn) return { type: 'legacy', globalBtn };
			}

			// 3) Last resort (LeetCode renames things again): hang the toggle above the table
			if (Date.now() - start > FALLBACK_AFTER_MS) {
				const block = findRankTableBlock();
				if (block) return { type: 'modern', fallbackBlock: block };
			}
			await sleep(100);
		}
		return null;
	}

	// ── INIT ENTRY POINT ──
	async function initFriendsTab() {
		if (!isRankingPath() || initInFlight) return;

		// Modern toggle already mounted → only make sure we are not showing stale Friends state
		// after an SPA hop to a different contest.
		const mounted = document.getElementById(TOGGLE_ID);
		if (mounted) {
			const key = getContestKey() || '';
			if (mounted.dataset.contest !== key) {
				mounted.dataset.contest = key;
				showGlobalView(mounted.querySelector('[data-lcf-view="global"]'));
			}
			return;
		}

		initInFlight = true;
		try {
			const layout = await detectLayout();
			if (!layout) { lastInitFailAt = Date.now(); return; }
			if (layout.type === 'legacy') initLegacyTabs(layout.globalBtn);
			else initModernToggle(layout);
		} finally {
			initInFlight = false;
		}
	}

	// ── CLICK HANDLERS (shared by both layouts; `this` is the clicked button) ──
	function onGlobalClick()  { showGlobalView(this); }
	function onFriendsClick() { showFriendsView(this); }
	function onLLMClick()     { showLLMView(this); }

	// ── LEGACY LAYOUT: hook Global, add a Friends tab between Global and LLM ──
	function initLegacyTabs(globalBtn) {
		if (document.querySelector('#' + LEGACY_FRIENDS_ID)) {
			// still hook Global if not yet done
			if (!globalBtn.hasAttribute('data-friends-global-hooked')) {
				globalBtn.setAttribute('data-friends-global-hooked', '1');
				globalBtn.addEventListener('click', onGlobalClick);
			}
			return;
		}

		// hook Global for toggling back
		globalBtn.setAttribute('data-friends-global-hooked', '1');
		globalBtn.addEventListener('click', onGlobalClick);

		// insert Friends right after Global (before LLM when it exists)
		const tabs = Array.from(globalBtn.parentElement.querySelectorAll('button'));
		const idx = tabs.indexOf(globalBtn);
		const llmBtn = idx >= 0 ? tabs[idx + 1] : null;
		if (llmBtn) llmBtn.addEventListener('click', onLLMClick);

		const friendsBtn = globalBtn.cloneNode(true);
		friendsBtn.id = LEGACY_FRIENDS_ID;
		friendsBtn.textContent = 'Friends';
		friendsBtn.setAttribute('data-state', 'inactive');
		friendsBtn.setAttribute('aria-state', 'false');
		friendsBtn.setAttribute('tabindex', 0);
		friendsBtn.addEventListener('click', onFriendsClick);
		globalBtn.parentElement.insertBefore(friendsBtn, llmBtn || null);

		// make space
		const tabGroup = globalBtn.parentElement;
		tabGroup.style.display  = 'flex';
		tabGroup.style.flexWrap = 'nowrap';
		tabGroup.style.width    = 'fit-content';
		tabGroup.style.gap      = '0.5rem';
	}

	// ── MODERN LAYOUT: mount our own  [Global | Friends]  switch ──
	function injectToggleStyles() {
		if (document.getElementById('lcf-toggle-styles')) return;
		const style = document.createElement('style');
		style.id = 'lcf-toggle-styles';
		// colors follow LeetCode's per-contest accent (--ranking-primary / --ranking-foreground),
		// the same variables its pagination "active" pill uses, so the switch blends into the new UI.
		style.textContent = `
			.lcf-toggle-holder { display: flex; width: 100%; padding: 0 0 12px; }
			.lcf-toggle {
				display: inline-flex; align-items: center; gap: 2px; flex: none;
				padding: 3px; border-radius: 10px;
				background: rgba(0,0,0,0.06);
			}
			html.dark .lcf-toggle { background: rgba(255,255,255,0.08); }
			.lcf-tab {
				appearance: none; border: 0; margin: 0; cursor: pointer;
				padding: 3px 12px; border-radius: 8px;
				font: inherit; font-size: 14px; font-weight: 500; line-height: 20px; white-space: nowrap;
				background: transparent; color: rgba(0,0,0,0.6);
				transition: background-color .15s ease, color .15s ease;
			}
			html.dark .lcf-tab { color: rgba(255,255,255,0.6); }
			.lcf-tab:hover { color: rgba(0,0,0,0.9); }
			html.dark .lcf-tab:hover { color: #fff; }
			.lcf-tab[data-state="active"],
			.lcf-tab[data-state="active"]:hover {
				background: hsl(var(--ranking-primary, 36 100% 54%));
				color: hsl(var(--ranking-foreground, 0 0% 10%));
			}
			.lcf-tab:focus-visible {
				outline: 2px solid hsl(var(--ranking-primary, 36 100% 54%)); outline-offset: 1px;
			}
		`;
		document.head.appendChild(style);
	}

	function buildToggle(contestKey) {
		const wrap = document.createElement('div');
		wrap.id = TOGGLE_ID;
		wrap.className = 'lcf-toggle';
		wrap.setAttribute('role', 'group');
		wrap.setAttribute('aria-label', 'Ranking view');
		wrap.dataset.contest = contestKey || '';

		const make = (view, label, handler) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.className = 'lcf-tab';
			b.textContent = label;
			b.dataset.lcfView = view;
			const active = view === 'global';
			b.setAttribute('data-state', active ? 'active' : 'inactive');
			b.setAttribute('aria-pressed', String(active));
			b.addEventListener('click', handler);
			return b;
		};
		wrap.append(make('global', 'Global', onGlobalClick), make('friends', 'Friends', onFriendsClick));
		return wrap;
	}

	function initModernToggle({ anchor, fallbackBlock }) {
		if (document.getElementById(TOGGLE_ID)) return;
		injectToggleStyles();
		const toggle = buildToggle(getContestKey());

		if (anchor && anchor.parentElement) {
			// sits in the same row as the participants / AK stats, on their left
			anchor.parentElement.insertBefore(toggle, anchor);
		} else if (fallbackBlock && fallbackBlock.parentElement) {
			const holder = document.createElement('div');
			holder.className = 'lcf-toggle-holder';
			holder.appendChild(toggle);
			fallbackBlock.parentElement.insertBefore(holder, fallbackBlock);
		}
	}

		// ── TAB STATE UTIL ──
		// This is primarily used for updating the tab states when switching between Global, Friends, and LLM views.
	function setTabState(activeBtn) {
			const tabGroup = activeBtn.parentElement;
			const buttons = Array.from(tabGroup.querySelectorAll('button'));
			buttons.forEach(btn => {
				const isActive = btn === activeBtn;
				btn.setAttribute('data-state', isActive ? 'active' : 'inactive');
				// modern toggle: plain toggle buttons (both stay tabbable)
				if (btn.classList.contains('lcf-tab')) {
					btn.setAttribute('aria-pressed', String(isActive));
					return;
				}
				// legacy tab group (Radix tabs)
				btn.setAttribute('aria-state', String(isActive));
				btn.setAttribute('tabindex', isActive ? 0 : -1);
			});
	}
		
		// ── RESTORE GLOBAL VIEW ──
	// Button whose Friends table is currently on screen (null = not showing friends). Drives auto-refresh.
	let friendsViewBtn = null;

	function showGlobalView(activeBtn) {
			// update button states
			if (activeBtn) setTabState(activeBtn);
			const url = new URL(location.href);
			if (url.searchParams.get('region') === 'friends') {
					url.searchParams.set('region', 'global_v2');
					history.replaceState(null, '', url.toString());
			}
			friendsViewBtn = null;
			undoFriendsRender();
	}

	// Puts the original (global) table back exactly as LeetCode rendered it
	function undoFriendsRender() {
			// undo rank hides
			TOGGLE_STATE.rankHidden.forEach(el => el.style.display = '');
			// remove added friend rank cells
			TOGGLE_STATE.rankAdded.forEach(el => el.remove());
		
			// undo row hides
			TOGGLE_STATE.rowsHidden.forEach(el => el.style.display = '');
			// remove added friend rows
			TOGGLE_STATE.rowsAdded.forEach(el => el.remove());
		
			// show pagination
			if (TOGGLE_STATE.paginationCtrl) {
				TOGGLE_STATE.paginationCtrl.style.display = '';
			}
		
			// reset state
			TOGGLE_STATE = { rankHidden: [], rankAdded: [], rowsHidden: [], rowsAdded: [], paginationCtrl: null };
	}
		
		// ── FRIENDS STATUS (why can't we show a table?) ──
	// ready              : at least one current friend has a result for this contest
	// no-friends         : friends list is empty
	// none-participated  : we already crawled for every current friend and found nobody
	// error              : last crawl failed (and none is running now)
	// loading            : crawl pending / running
	function getFriendsStatus(friendSlugs, entry) {
		if (!friendSlugs.length) return 'no-friends';
		if (friendSlugs.some(slug => entry?.data?.[slug])) return 'ready';
		const crawled = new Set(entry?.crawledSlugs || []);
		if (friendSlugs.every(slug => crawled.has(slug))) return 'none-participated';
		if (entry?.error && !crawlInProgress) return 'error';
		return 'loading';
	}

	const STATUS_COPY = {
		'no-friends':        { icon: '⭐', title: 'No friends added yet',
			text: 'Open a LeetCode profile and click the ☆ next to “Rank” to add a friend.' },
		'none-participated': { icon: '🤷', title: 'No friends in this contest',
			text: 'None of your friends were found on this leaderboard (we scan the top 12,500 ranks).' },
		'error':             { icon: '⚠️', title: 'Couldn’t fetch standings',
			text: 'LeetCode didn’t respond. Reload the page to try again.' },
		'loading':           { icon: null, title: 'Fetching your friends’ contest standings…',
			text: 'We appreciate your patience—it won’t take long.' },
	};

	let statusDialogCleanup = null;
	function closeFriendsDialog() {
		if (statusDialogCleanup) { statusDialogCleanup(); statusDialogCleanup = null; }
		const el = document.getElementById('friends-loading-modal');
		if (el) el.remove();
	}

	function showFriendsStatusDialog(status, activeBtn) {
		closeFriendsDialog();

		// Only inject our styles once
		if (!document.getElementById('friends-modal-styles')) {
			const style = document.createElement('style');
			style.id = 'friends-modal-styles';
			style.textContent = `
				@keyframes fadeInModal { from { opacity: 0; } to { opacity: 1; } }
				#friends-loading-modal { animation: fadeInModal 0.2s ease-out; }
				.friends-modal-spinner {
					border: 4px solid rgba(255,255,255,0.2);
					border-top: 4px solid var(--modal-text, #fff);
					border-radius: 50%;
					width: 32px; height: 32px;
					animation: spin 1s linear infinite;
					margin: 0 auto 16px;
				}
				@keyframes spin { to { transform: rotate(360deg); } }
			`;
			document.head.appendChild(style);
		}

		const copy = STATUS_COPY[status];
		const modal = document.createElement('div');
		modal.id = 'friends-loading-modal';
		modal.setAttribute('role', 'alertdialog');
		modal.setAttribute('aria-modal', 'true');
		Object.assign(modal.style, {
			position: 'fixed', inset: '0', background: 'rgba(0,0,0,0.6)',
			display: 'flex', alignItems: 'center', justifyContent: 'center',
			zIndex: 9999, fontFamily: '"Segoe UI", Tahoma, sans-serif',
		});

		const box = document.createElement('div');
		Object.assign(box.style, {
			backgroundColor: 'var(--lc-bg, #1e1e1e)', color: 'var(--modal-text, #fff)',
			padding: '28px', borderRadius: '10px', boxShadow: '0 6px 20px rgba(0,0,0,0.3)',
			maxWidth: '300px', textAlign: 'center', lineHeight: '1.6', position: 'relative',
		});

		const head = copy.icon
			? `<div style="font-size:28px; margin-bottom:8px;" aria-hidden="true">${copy.icon}</div>`
			: `<div class="friends-modal-spinner" aria-hidden="true"></div>`;
		box.innerHTML = `
			${head}
			<div style="font-size:16px; font-weight:600; margin-bottom:6px;">${copy.title}</div>
			<div style="font-size:14px; opacity:0.8;">${copy.text}</div>
		`;

		const closeBtn = document.createElement('button');
		closeBtn.setAttribute('aria-label', 'Close dialog');
		closeBtn.innerHTML = '✕';
		Object.assign(closeBtn.style, {
			position: 'absolute', top: '8px', right: '8px', width: '28px', height: '28px',
			border: 'none', borderRadius: '50%', background: 'rgba(255,255,255,0.1)',
			color: '#fff', fontSize: '16px', cursor: 'pointer', transition: 'background 0.2s ease',
		});
		closeBtn.addEventListener('mouseenter', () => { closeBtn.style.background = 'rgba(255,255,255,0.2)'; });
		closeBtn.addEventListener('mouseleave', () => { closeBtn.style.background = 'rgba(255,255,255,0.1)'; });
		closeBtn.addEventListener('click', closeFriendsDialog);
		box.appendChild(closeBtn);
		modal.appendChild(box);
		document.body.appendChild(modal);

		// Re-evaluate as soon as new crawl results / friends arrive (never spins forever: the status
		// above always resolves to ready / none-participated / error once a crawl finishes).
		if (status !== 'no-friends') {
			const onChange = (changes, area) => {
				if (area === 'local' && (changes.contestRankings || changes.friendsList)) {
					closeFriendsDialog();
					showFriendsView(activeBtn);
				}
			};
			chrome.storage.onChanged.addListener(onChange);
			statusDialogCleanup = () => chrome.storage.onChanged.removeListener(onChange);
		}

		// Friend added after the last crawl and nothing running → fetch now instead of waiting for the 10-min timer
		if (status === 'loading' && !crawlInProgress) crawlContestRankings();
	}

		// ── RENDER FRIENDS VIEW ──
	async function showFriendsView(activeBtn) {
		try{
			// If we’re coming from an LLM view, jump back to the global_v2 URL first
			const url = new URL(location.href);
			const region = url.searchParams.get('region');
			if (region === 'global_v2' || region === 'llm') {
					url.searchParams.set('region', 'friends');
					history.replaceState(null, '', url.toString());
			}
			// additional LLM->Friends UI tweaks
			if (region === 'llm') {
					const showEl = document.querySelector(
					"#__next > div.w-full.bg-\\[\\#ffffff\\].dark\\:bg-\\[\\#1a1a1a\\] > div > div.mx-auto.w-full.grow.p-0.md\\:max-w-none.md\\:p-0.lg\\:max-w-none > div > div.hidden"
					);
					const hideEl = document.querySelector(
					"#__next > div.w-full.bg-\\[\\#ffffff\\].dark\\:bg-\\[\\#1a1a1a\\] > div > div.mx-auto.w-full.grow.p-0.md\\:max-w-none.md\\:p-0.lg\\:max-w-none > div > div:nth-child(4)"
					);
					if (showEl) showEl.classList.remove('hidden');
					if (hideEl) hideEl.classList.add('hidden');
			}
		
			// From here on, we’re on the global_v2 page — proceed with the “hide global + show friends” logic
			// extract contest identifiers from the path
			const m = location.pathname.match(RANKING_PATH_RE);
			if (!m) return;
			const contestType = m[1];
			const contestKey  = `${m[1]}-${m[2]}`;
		
			// fetch friendsList and contestRankings from storage
			const { friendsList = {} } = await new Promise(r => chrome.storage.local.get('friendsList', r));
			const friendSlugs = Object.keys(friendsList);
			const { contestRankings = {} } = await new Promise(r => chrome.storage.local.get('contestRankings', r));
			const entry = contestRankings[contestKey];

			// Not ready to show a table? (no friends / still fetching / nobody participated / fetch failed)
			// → show an explanatory dialog instead of spinning forever.
			const status = getFriendsStatus(friendSlugs, entry);
			if (status !== 'ready') {
				showFriendsStatusDialog(status, activeBtn);
				return;
			}
			// A friend was added since the last crawl → refresh in the background (table updates itself when done).
			// Skipped for ~1 min after a failed crawl so a broken API can't cause a retry loop.
			const crawledNow = new Set(entry.crawledSlugs || []);
			if (!crawlInProgress && friendSlugs.some(sl => !crawledNow.has(sl)) &&
				(!entry.error || Date.now() - entry.error > 60 * 1000)) {
				crawlContestRankings();
			}
			// only people who are still in the friends list (unfriended users may linger in the cache)
			const dataObj = {};
			friendSlugs.forEach(slug => { if (entry.data[slug]) dataObj[slug] = entry.data[slug]; });

      // Update tab‐states for all buttons
			if (activeBtn) setTabState(activeBtn);
		
			// (re-)render: drop a previous friends table first so refreshes never stack up
			undoFriendsRender();
			friendsViewBtn = activeBtn || null;

			// sort friend entries by rank
			const friends = Object.values(dataObj).sort((a, b) => a.rank - b.rank);
			// Hide global “Rank” header cells, then append friend‐only cells ──
      // No need to call waitForXPath here, since we’re already on the ranking page
			const rankDiv = document.evaluate("//div[text()='Rank']", document, null,
				XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
			if (!rankDiv) return;
			const rankHeaderRow = rankDiv.parentElement.parentElement;
			const allRankCells  = Array.from(rankHeaderRow.children);
		
			allRankCells.slice(1).forEach(el => {
				TOGGLE_STATE.rankHidden.push(el);
				el.style.display = 'none';
			});
		
			const templateCell = allRankCells[0].cloneNode();
			friends.forEach((f, idx) => {
				const cell = templateCell.cloneNode();
				if (idx % 2 === 0) cell.style.backgroundColor = ALT_ROW_BG;
				cell.textContent = `${f.rank + 1}`;
				rankHeaderRow.appendChild(cell);
				TOGGLE_STATE.rankAdded.push(cell);
			});
		
			// Hide global rows and append each friend row ──
      // No need to call waitForXPath here, since we’re already on the ranking page
			const nameDiv = document.evaluate("//div[text()='Name']", document, null,
				XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
			if (!nameDiv) return;
			let grandpa = nameDiv.parentElement;
			for (let i = 0; i < 2; i++) grandpa = grandpa.parentElement;
		
			Array.from(grandpa.children).forEach(r => {
				TOGGLE_STATE.rowsHidden.push(r);
				r.style.display = 'none';
			});
			
			// --- build and insert header row once ---
			const qHTML = Array.from({ length: 4 }, (_, idx) => {
				return `
						<div class="flex h-full w-full items-center gap-2 rounded-md px-2 text-gray-400">
								<div>Q(${idx + 1})</div>
						</div>`;
			}).join('');

			const newHeaderHTML = `
				<div class="flex h-[50px] min-w-[fit-content] items-start rounded-r-lg overflow-hidden transition-opacity">
						<div class="flex h-[50px] w-full min-w-[fit-content] items-start transition-all duration-500 ease-out">
								<div class="flex h-[50px] flex-[1_0_0] items-center self-stretch relative min-w-[170px] overflow-hidden p-0">
										<div class="absolute flex w-full min-w-[170px] items-center gap-4 overflow-hidden px-4">
												<div class="flex items-center gap-1 overflow-hidden">
														<div class="truncate">Name</div>
												</div>
										</div>
								</div>
								<div class="flex h-[50px] flex-[1_0_0] items-center self-stretch p-4 min-w-[60px] max-w-[100px]">
										Score
								</div>
								<div class="flex h-[50px] flex-[1_0_0] items-center self-stretch p-4 min-w-[130px] max-w-[140px]">
										Finish Time
								</div>
								${qHTML}
						</div>
				</div>`.trim();

			// create and append header
			const headerWrapper = document.createElement('div');
			headerWrapper.innerHTML = newHeaderHTML;
			const headerEl = headerWrapper.firstElementChild;
			grandpa.appendChild(headerEl);
			TOGGLE_STATE.rowsAdded.push(headerEl);

			friends.forEach((f, idx) => {
				const info = f.info;
				const flag = info.country_name && window.countryFlagMap?.[info.country_name]
						? window.countryFlagMap[info.country_name] : '';
				const overall = getElapsedTime(info.finish_time, contestType);

				// only take up to four submissions
				const subs = info.submissions.slice(0, 4); 
				const qHTML = subs.map(s => {
						const { date, lang } = s.data;
						if (date === -1) {
								return `
										<div class="flex h-full w-full items-center gap-2 rounded-md px-2 text-gray-400">
												<span style="display:block; width:14px; height:14px;"></span>
												<div>—</div>
										</div>`;
						}
						const iconUrl = chrome.runtime.getURL(`language-icons/${lang}.svg`);
						return `
								<div class="flex h-full w-full items-center gap-2 rounded-md px-2 cursor-pointer ranking-guide-anchor">
										<span style="display:block;">
												<img src="${iconUrl}" alt="${lang} logo" width="14" height="14"/>
										</span>
										<div>${getElapsedTime(date, contestType)}</div>
								</div>`;
				}).join('');

				const rowHTML = `
						<div class="flex h-[50px] min-w-[fit-content] items-start rounded-r-lg overflow-hidden transition-opacity">
								<div class="flex h-[50px] w-full min-w-[fit-content] items-start transition-all duration-500 ease-out">
										<div class="flex h-[50px] flex-[1_0_0] items-center self-stretch relative min-w-[170px] overflow-hidden p-0">
												<div class="absolute flex w-full min-w-[170px] items-center gap-4 overflow-hidden px-4">
														<a class="no-underline hover:text-blue-s dark:hover:text-dark-blue-s truncate flex items-center gap-4 overflow-hidden" href="/u/${info.user_slug}/">
																<div class="flex items-center gap-1 overflow-hidden">
																		<div class="truncate">${info.username}${flag ? ' ' + flag : ''}</div>
																</div>
														</a>
												</div>
										</div>
										<div class="flex h-[50px] flex-[1_0_0] items-center self-stretch p-4 min-w-[60px] max-w-[100px]">
												${info.score}
										</div>
										<div class="flex h-[50px] flex-[1_0_0] items-center self-stretch p-4 min-w-[130px] max-w-[140px]">
												${overall}
										</div>
										${qHTML}
								</div>
						</div>`.trim();

				const wrapper = document.createElement('div');
				wrapper.innerHTML = rowHTML;
				const rowEl = wrapper.firstElementChild;
				if (idx % 2 === 0) rowEl.style.backgroundColor = ALT_ROW_BG;
				grandpa.appendChild(rowEl);
				TOGGLE_STATE.rowsAdded.push(rowEl);
			});

		
			// ── 3) Hide the original pagination control ──
			let ctrl = grandpa.parentElement;
			ctrl = ctrl.parentElement && ctrl.parentElement.parentElement;
			if (ctrl && ctrl.children[1]) {
				TOGGLE_STATE.paginationCtrl = ctrl.children[1];
				TOGGLE_STATE.paginationCtrl.style.display = 'none';
			}
		}
		catch(e){

		}
	} 
		
		
	function showLLMView(activeBtn) {
			friendsViewBtn = null;
			if (activeBtn) setTabState(activeBtn);
			// …existing LLM logic…
	}

	// ── CONFIG ──
  const MAX_CONCURRENCY = 6;
  const BATCH_SIZE = 250;
  const BATCH_DELAY_MS = 6000;

  // ── HELPERS ──
  // 1) A simple pool to run up to poolLimit promises in parallel
  async function asyncPool(poolLimit, array, iteratorFn) {
    const ret = [];
    const executing = new Set();
    for (const item of array) {
      const p = Promise.resolve().then(() => iteratorFn(item));
      ret.push(p);
      executing.add(p);
      const clean = () => executing.delete(p);
      p.then(clean).catch(clean);
      if (executing.size >= poolLimit) {
        await Promise.race(executing);
      }
    }
    return Promise.all(ret);
  }

  // 2) Fetch one page, retrying once on 429
  async function fetchPage(contestKey, page, friendSlugs, questionIds) {
    try {
      const resp = await fetch(
        `https://leetcode.com/contest/api/ranking/${contestKey}/?pagination=${page}&region=global_v2`
      );
      if (resp.status === 429) {
        // single retry after small delay
        await new Promise(r => setTimeout(r, 1000));
        return fetchPage(contestKey, page, friendSlugs, questionIds);
      }
      if (!resp.ok) return [];
      const json = await resp.json();
      return (json.total_rank || [])
        .filter(e => friendSlugs.has(e.user_slug))
        .map(entry => {
          // rebuild ordered submissions array
          const subs = entry.submissions || {};
          entry.submissions = questionIds.map(qid => ({
            question_id: qid,
            data: subs[qid] || { date: -1, lang: null },
          }));
          return entry;
        });
    } catch {
      return [];
    }
  }

  // 3) Split pages into batches and throttle between them
  async function crawlInBatches(allPages, contestKey, friendSlugs, questionIds) {
    const batches = [];
    for (let i = 0; i < allPages.length; i += BATCH_SIZE) {
      batches.push(allPages.slice(i, i + BATCH_SIZE));
    }

    let results = [];
    for (const batch of batches) {
      const batchResults = await asyncPool(
        MAX_CONCURRENCY,
        batch,
        page => fetchPage(contestKey, page, friendSlugs, questionIds)
      );
      results = results.concat(...batchResults);
      // throttle before next batch
      await new Promise(r => setTimeout(r, BATCH_DELAY_MS));
    }
    return results;
  }

  // ── MAIN FUNCTION ──
  let crawlInProgress = false;

  async function markCrawlError(contestKey) {
    if (!contestKey) return;
    const { contestRankings = {} } = await new Promise(r => chrome.storage.local.get('contestRankings', r));
    const c = contestRankings[contestKey] || { timestamp: 0, data: {} };
    c.error = Date.now();
    contestRankings[contestKey] = c;
    await new Promise(r => chrome.storage.local.set({ contestRankings }, r));
  }

  async function crawlContestRankings() {
    if (crawlInProgress) return;
    let contestKey = null;
    try{
      const m = location.pathname.match(RANKING_PATH_RE);
      if (!m) return;
      contestKey = `${m[1]}-${m[2]}`;
      crawlInProgress = true;

      // load friends
      const { friendsList = {} } = await new Promise(r =>
        chrome.storage.local.get("friendsList", r)
      );
      const friendSlugs = new Set(Object.keys(friendsList));
      if (!friendSlugs.size) return;

      // load existing data
      const { contestRankings = {} } = await new Promise(r =>
        chrome.storage.local.get("contestRankings", r)
      );
      const thisContest = contestRankings[contestKey] || { timestamp: 0, data: {} };

      // fetch question order
      const infoResp = await fetch(
        `https://leetcode.com/contest/api/info/${contestKey}/`
      );
      let questionIds = [];
      if (infoResp.ok) {
        try {
          const infoJson = await infoResp.json();
          questionIds = (infoJson.questions || []).map(q => String(q.question_id));
        } catch {}
      }

      // get total pages from page 1
      const firstResp = await fetch(
        `https://leetcode.com/contest/api/ranking/${contestKey}/?pagination=1&region=global_v2`
      );
      if (!firstResp.ok) throw new Error('ranking API not reachable');
      const firstJson = await firstResp.json();
      const totalNum = firstJson.user_num || 0;
      const pageSize = 25;
      const totalPages = 500;
      const allPages = Array.from({ length: totalPages }, (_, i) => i + 1);

      // crawl in throttled batches
      const friendEntries = await crawlInBatches(
        allPages, contestKey, friendSlugs, questionIds
      );

      // merge results.
      // 1) inside ONE crawl a user can show up twice (the leaderboard shifts while pages are fetched) → keep the best rank
      // 2) across crawls always take the fresh entry – during a live contest a friend's rank only gets WORSE
      //    as others solve, so the old "keep the better rank" rule froze their row at stale values.
      const fresh = {};
      friendEntries.forEach(entry => {
        const prev = fresh[entry.user_slug];
        if (!prev || entry.rank <= prev.rank) fresh[entry.user_slug] = { rank: entry.rank, info: entry };
      });
      Object.assign(thisContest.data, fresh);

      // save back (crawledSlugs lets the UI tell “nobody participated” apart from “not fetched yet”)
      thisContest.timestamp = Date.now();
      thisContest.crawledSlugs = Array.from(friendSlugs);
      delete thisContest.error;
      contestRankings[contestKey] = thisContest;
      await new Promise(r => chrome.storage.local.set({ contestRankings }, r));
    } catch{
      try { await markCrawlError(contestKey); } catch {}
    } finally {
      crawlInProgress = false;
    }
  }


		
	// ── TIME FORMAT HELPER ──
	function getElapsedTime(submissionUnix, contestType) {
		const submissionDate = new Date(submissionUnix * 1000);
		const startHourIST = contestType.startsWith('weekly') ? 8 : 20;
		const istOffsetMin = 5 * 60 + 30;
		const y = submissionDate.getUTCFullYear(),
					mo = submissionDate.getUTCMonth(),
					d = submissionDate.getUTCDate();
		const startUTC = new Date(Date.UTC(y,mo,d,startHourIST,0,0));
		startUTC.setUTCMinutes(startUTC.getUTCMinutes() - istOffsetMin);
		const diff = submissionDate - startUTC;
		if (diff < 0) return '00:00:00';
		let sec = Math.floor(diff/1000),
				h = Math.floor(sec/3600); sec %= 3600;
		let m = Math.floor(sec/60); sec %= 60;
		const p = n => String(n).padStart(2,'0');
		return `${p(h)}:${p(m)}:${p(sec)}`;
	}

	// ── XPATH UTILITY ──
  // This function waits for an XPath to resolve, returning the first matching element or rejecting after a timeout
	function waitForXPath(xpath, timeout = 5000) {
		return new Promise((resolve,reject) => {
			const start = Date.now();
			(function check() {
				const r = document.evaluate(xpath, document, null,
					XPathResult.FIRST_ORDERED_NODE_TYPE, null);
				if (r.singleNodeValue) return resolve(r.singleNodeValue);
				if (Date.now() - start > timeout) return reject();
				requestAnimationFrame(check); // we could use setTimeout, but requestAnimationFrame is more efficient
			})();
		});
	}

	// ── FRIEND STAR INJECTION ──
	async function injectStar() {
		try{
      const match = window.location.pathname.match(PROFILE_URL_REGEX);
      if (!match) return;
      const userSlug = match[1];
      try {
        const rankDiv = await waitForXPath("//span[text()='Rank']");
        const rankContainer = rankDiv.parentElement;
        if (rankContainer.querySelector(`[${STAR_ATTRIBUTE}]`)) return;

        const header = rankContainer.closest('div.flex.flex-col');
        const nameDiv = header.querySelector('div.text-base.font-semibold');
        const username = nameDiv ? nameDiv.textContent.trim() : userSlug;
        const slugDiv = header.querySelector('div.text-xs');
        const slug = slugDiv ? slugDiv.textContent.trim() : userSlug;

        const star = document.createElement('span');
        star.setAttribute(STAR_ATTRIBUTE, slug);
        star.style.cursor = 'pointer';
        star.style.marginLeft = '8px';

        chrome.storage.local.get('friendsList', data => {
          star.textContent = data.friendsList?.[slug] ? '⭐' : '☆';
        });

        star.addEventListener('click', () => {
          chrome.storage.local.get('friendsList', data => {
            const friends = data.friendsList || {};
            if (friends[slug]) {
              if (!confirm(`Remove friend ${username}?`)) return;
              delete friends[slug];
              star.textContent = '☆';
            } else {
              if (!confirm(`Do you want friend ${username}?`)) return;
              friends[slug] = { username, userSlug: slug};
              star.textContent = '⭐';
            }
            chrome.storage.local.set({ friendsList: friends });
          });
        });

        rankContainer.appendChild(star);
      } catch {

      }
    } catch{
      
    }
	}

	// ── SPA NAV OBSERVER ──
	// This observer detects when the user navigates to a different contest ranking page
	// This is helpful for SPA since, reloads are not triggered when someone navigates to a different contest ranking page.
	let lastPath = location.pathname;
	let initTimer = null;
	new MutationObserver(() => {
		if (location.pathname !== lastPath) {
			lastPath = location.pathname;
			injectStar();
			initFriendsTab();
			schedulePeriodicCrawl();
			return;
		}
		// React can re-render the header area and drop our control → mount it again.
		if (initTimer || initInFlight || !isRankingPath()) return;
		if (document.getElementById(TOGGLE_ID) || document.getElementById(LEGACY_FRIENDS_ID)) return;
		if (Date.now() - lastInitFailAt < INIT_RETRY_COOLDOWN_MS) return;
		initTimer = setTimeout(() => { initTimer = null; initFriendsTab(); }, 300);
	}).observe(document, { subtree: true, childList: true });

	// ── LIVE UPDATES ──
	// chrome.storage events also reach tabs other than the one that wrote (e.g. star clicked on a profile tab).
	let refreshTimer = null;
	chrome.storage.onChanged.addListener((changes, area) => {
		if (area !== 'local' || !isRankingPath()) return;

		// A friend was ADDED (maybe mid-contest) → fetch their standings now instead of waiting for the timer.
		if (changes.friendsList) {
			const before = Object.keys(changes.friendsList.oldValue || {});
			const after  = Object.keys(changes.friendsList.newValue || {});
			if (after.some(sl => !before.includes(sl)) && !crawlInProgress) crawlContestRankings();
		}

		// Friends table currently on screen → redraw with the new data (debounced).
		if ((changes.contestRankings || changes.friendsList) && friendsViewBtn && friendsViewBtn.isConnected) {
			clearTimeout(refreshTimer);
			refreshTimer = setTimeout(() => {
				if (friendsViewBtn && friendsViewBtn.isConnected) showFriendsView(friendsViewBtn);
			}, 200);
		}
	});

	// ── INITIAL RUN ──
	injectStar();
	initFriendsTab();
	schedulePeriodicCrawl();

})();
