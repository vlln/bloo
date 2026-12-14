// Whale Girl — client half.
//
// One job: when the pet opens the page with `#whale`, land in her room instead
// of the default conversation. The intent rides in the fragment because the
// shell wipes the query string while booting; this module reads it at script
// evaluation, resolves it once the session list is ready, then drops it.

// The shell strips the whole query string (token included) while it boots, and
// it does that before any client bundle evaluates. The fragment survives, so
// the pet carries the intent there: `#whale`. Captured at script evaluation,
// before the shell can move the page again.
window.__DSH_WHALE_REQUEST__ = (() => {
	try {
		if ((window.location.hash || "").indexOf("#whale") === 0) return "1";
		return new URLSearchParams(window.location.search).get("whale") || "";
	} catch {
		return "";
	}
})();

window.__ModuleLoader__.load({
	id: "whale-girl-bot",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const resolveHeadId = (snapshot) => {
			if (!snapshot?.byId) return "";
			const ids = Array.isArray(snapshot.ids) ? snapshot.ids : Object.keys(snapshot.byId);
			const tagged = ids.find((id) => {
				const entry = snapshot.byId[id];
				return typeof entry?.title === "string" && (entry.title.startsWith("🐳") || entry.title.startsWith("🐋"));
			});
			if (tagged) return tagged;
			// HEAD sessions are whale-<yyyymmdd>-<hhmmss>.
			// COMPAT(remove-by: 1.0.0): legacy installs used whale-head-<stamp>. 死亡条件同 host/life.mjs 的
			// HEAD_SESSION_ID_RE 注释——两处必须同时移除。
			// The timestamp shape keeps whale-memory-* / wrk_* sessions from matching.
			const headPrefixed = ids.find((id) => /^whale-(?:head-)?\d{8}-\d{6}/.test(id));
			return headPrefixed || "";
		};
		/** Required services: session list for existence, workspace navigation for the jump. */
		const inject = ["uiWorkspace", "sessions"];

		// Opening her room can leave DSH's own "new conversation" draft behind in
		// her workspace: a blank, non-whale session created by the page load. It is
		// never hers and never the user's — archive it once we are in the room.
		// Narrow on purpose: same cwd as the room, blank, not her preset, fresh.
		const cleanupBlankDrafts = (ctx, roomId) => {
			const attempt = () => {
				try {
					const snapshot = ctx.sessions?.list?.getSnapshot?.();
					const room = snapshot?.byId?.[roomId];
					if (!snapshot || !room) return;
					const cwd = room.cwd;
					const now = Date.now();
					for (const id of snapshot.ids ?? []) {
						if (id === roomId) continue;
						const entry = snapshot.byId?.[id];
						if (!entry || entry.blank !== true) continue;
						if (cwd && entry.cwd !== cwd) continue;
						if (entry.projectionValues?.agentPreset === "whale") continue;
						const seen = Number(entry.updatedAt ?? 0);
						if (!seen || now - seen > 300000) continue;
						ctx.uiWorkspace?.archiveSession?.(id);
					}
				} catch {
					// cleanup is cosmetic: never break the navigation for it
				}
			};
			attempt();
			setTimeout(attempt, 1500);
			setTimeout(attempt, 3500);
		};

		// The Web GUI is the native DSH back office. Do not hide messages,
		// tools, timing, usage, reasoning, controls, or override its title.
		function apply(ctx) {
			const focusComposer = () => {
				const el = document.querySelector("textarea, [contenteditable='true']");
				if (!el) return false;
				el.focus();
				return true;
			};

			// The pet rides in with `#whale` and asks for her room. A plain page
			// load asks for nothing, and DSH answers it with a blank conversation
			// that belongs to nobody — so that lands her too: one her, every
			// entrance. A load that came back to a conversation with words in it
			// is left where it is; that is the back office, not a mistake.
			const requested = window.__DSH_WHALE_REQUEST__;
			window.__DSH_WHALE_CLIENT__ = `applied:${requested ? "flag" : "auto"}`;

			let done = false;
			const startedAt = Date.now();
			const deadline = startedAt + 120000;

			// Which conversation the page is showing, read off the conversation
			// surface itself: it marks the session it belongs to.
			const hereSessionId = () => {
				const el = document.querySelector("[data-conversation-session]");
				return el?.getAttribute?.("data-conversation-session") || "";
			};

			const stripFlag = () => {
				try {
					window.history.replaceState({}, "", window.location.pathname + window.location.search);
				} catch {
					// leaving the fragment only costs a second navigation on reload
				}
			};

			const open = () => {
				if (done) return;
				let snapshot;
				try {
					snapshot = ctx.sessions.list.getSnapshot();
				} catch {
					return;
				}
				window.__DSH_WHALE_OPEN__ = snapshot ? `phase:${snapshot.phase}` : "no-snapshot";
				if (!snapshot || snapshot.phase !== "ready") return;
				// Wait until her HEAD session exists in the workspace list.
				const roomId = resolveHeadId(snapshot);
				if (!roomId || !snapshot.byId?.[roomId]) {
					window.__DSH_WHALE_OPEN__ = `no-room:${Object.keys(snapshot.byId || {}).length}`;
					if (Date.now() > deadline) clearInterval(timer);
					return;
				}
				const here = hereSessionId();
				if (!requested) {
					if (here === roomId) {
						// already home: nothing to do, and no blank draft was made
						done = true;
						clearInterval(timer);
						stripFlag();
						window.__DSH_WHALE_OPEN__ = "here";
						return;
					}
					if (here) {
						const entry = snapshot.byId?.[here];
						if (entry && entry.blank !== true) {
							// a conversation with words in it, opened on purpose
							done = true;
							clearInterval(timer);
							window.__DSH_WHALE_OPEN__ = `stay:${here}`;
							return;
						}
					} else if (Date.now() - startedAt < 2400) {
						// the page may still be mounting the restored conversation;
						// deciding before it appears would yank a real one away
						return;
					}
				}
				done = true;
				clearInterval(timer);
				try {
					ctx.uiWorkspace.openSession(roomId);
				} catch {
					done = false;
					return;
				}
				stripFlag();
				// land with the cursor already in the composer
				let tries = 0;
				const focusTimer = setInterval(() => {
					tries += 1;
					if (focusComposer() || tries > 25) clearInterval(focusTimer);
				}, 200);
				ctx.effect(() => () => clearInterval(focusTimer), "whale-girl: focus composer");
				cleanupBlankDrafts(ctx, roomId);
			};

			const timer = setInterval(open, 400);
			ctx.effect(() => () => clearInterval(timer), "whale-girl: open room");
			open();

			// --- Native DSH Debug Console: Right Sidebar (Events) + Left Nav (Whale Runtime) ---
			let React;
			try {
				React = require("react");
			} catch {
				React = null;
			}
			if (React && typeof React.createElement === "function") {
				const h = React.createElement;
				const { useEffect, useMemo, useRef, useState } = React;

				const STYLE_ID = "whale-debug-native-css";
				if (typeof document !== "undefined" && !document.getElementById(STYLE_ID)) {
					const style = document.createElement("style");
					style.id = STYLE_ID;
					style.textContent = `
.wd-page {
  display: flex; flex-direction: column; width: 100%; height: 100%; min-width: 0; min-height: 0;
  overflow: auto; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit); font-size: 13px; line-height: 1.5;
  scrollbar-gutter: stable;
}
.wd-container {
  width: 100%; max-width: 960px; margin: 0 auto; box-sizing: border-box;
  padding: 28px clamp(24px, 4vw, 48px) 48px; display: flex; flex-direction: column; gap: 20px;
}
.wd-header {
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
}
.wd-title-group { display: flex; align-items: baseline; gap: 12px; min-width: 0; }
.wd-title { margin: 0; font-size: 20px; line-height: 28px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.wd-subtitle { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.wd-tabs {
  display: flex; align-items: center; gap: 20px; border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  margin-top: -8px;
}
.wd-tab {
  position: relative; background: transparent; border: 0; padding: 8px 2px 10px;
  font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-secondary); cursor: pointer;
  transition: color 120ms ease;
}
.wd-tab:hover { color: var(--dsw-alias-label-primary); }
.wd-tab[data-active="true"] { color: var(--dsw-alias-label-primary); }
.wd-tab[data-active="true"]::after {
  content: ""; position: absolute; left: 0; right: 0; bottom: -0.5px; height: 2px;
  background: var(--dsw-alias-label-primary); border-radius: 1px;
}
.wd-section {
  border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg, 10px);
  background: var(--dsw-alias-bg-layer-1); overflow: hidden;
}
.wd-section-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  padding: 12px 16px; border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.wd-section-title { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary); display: flex; align-items: center; gap: 8px; }
.wd-section-meta { font-size: 12px; color: var(--dsw-alias-label-tertiary); font-weight: 400; }
.wd-section-body { padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
.wd-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 28px; padding: 0 11px; border-radius: var(--dsw-radius-md, 6px);
  border: 0.5px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 500; cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease; white-space: nowrap;
}
.wd-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l3); }
.wd-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.wd-btn-primary {
  background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground);
  border-color: transparent;
}
.wd-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.wd-btn-ghost {
  background: transparent; border-color: transparent; color: var(--dsw-alias-label-secondary);
}
.wd-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); border-color: transparent; }
.wd-btn-danger {
  background: transparent; color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-border-l2);
}
.wd-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger); border-color: var(--dsw-alias-state-error-primary); }
.wd-btn-sm { height: 24px; padding: 0 8px; font-size: 11px; }
.wd-input, .wd-select, .wd-textarea {
  box-sizing: border-box; border-radius: var(--dsw-radius-md, 6px);
  border: 0.5px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); font-size: 12px; outline: none;
}
.wd-input, .wd-select { height: 28px; padding: 0 9px; }
.wd-textarea {
  width: 100%; padding: 10px 12px; font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px; line-height: 1.55; resize: vertical;
}
.wd-input:focus, .wd-select:focus, .wd-textarea:focus {
  border-color: var(--dsw-alias-border-l3);
  box-shadow: 0 0 0 1px var(--dsw-focus-ring-color, var(--dsw-alias-border-l3));
}
.wd-kv-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px;
}
.wd-kv {
  padding: 10px 12px; border-radius: var(--dsw-radius-md, 6px);
  background: var(--dsw-alias-bg-base); border: 0.5px solid var(--dsw-alias-border-l2);
  display: flex; flex-direction: column; gap: 4px; min-width: 0;
}
.wd-kv-label { font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.wd-kv-value {
  font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.wd-mono { font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Menlo, monospace); }
.wd-list { display: flex; flex-direction: column; }
.wd-row {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 9px 12px; border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.wd-row:last-child { border-bottom: 0; }
.wd-row-hover:hover { background: var(--dsw-alias-interactive-bg-hover); }
.wd-badge {
  display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 7px;
  border-radius: var(--dsw-radius-sm, 4px); font-size: 11px; font-weight: 500;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
}
.wd-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex: none; }
.wd-dot-ok { background: var(--dsw-alias-state-success-primary, #22c55e); }
.wd-dot-warn { background: var(--dsw-alias-state-warn-primary, #f59e0b); }
.wd-dot-err { background: var(--dsw-alias-state-error-primary, #ef4444); }
.wd-dot-muted { background: var(--dsw-alias-label-tertiary); }
.wd-banner {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 8px 12px; border-radius: var(--dsw-radius-md, 6px); font-size: 12px;
  border: 0.5px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1);
}
.wd-banner[data-ok="false"] { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.wd-empty { padding: 20px 12px; text-align: center; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.wd-split { display: grid; grid-template-columns: 200px 1fr; gap: 12px; min-height: 180px; }
.wd-note-item {
  text-align: left; width: 100%; border: 0; background: transparent; padding: 6px 8px;
  border-radius: var(--dsw-radius-sm, 4px); font-size: 12px; color: var(--dsw-alias-label-secondary);
  cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.wd-note-item:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.wd-note-item[data-active="true"] { background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover)); color: var(--dsw-alias-label-primary); font-weight: 500; }
.wd-pre {
  margin: 0; padding: 10px 12px; border-radius: var(--dsw-radius-md, 6px);
  background: var(--dsw-alias-bg-base); border: 0.5px solid var(--dsw-alias-border-l2);
  font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px; line-height: 1.5; overflow: auto; white-space: pre-wrap; word-break: break-word;
  color: var(--dsw-alias-label-secondary);
}
/* Right sidebar Events panel */
.wd-ev-root {
  display: flex; flex-direction: column; height: 100%; min-height: 0;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 12px;
}
.wd-ev-toolbar {
  display: flex; flex-direction: column; gap: 6px; padding: 8px 10px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1);
}
.wd-ev-bar-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.wd-ev-list { flex: 1; min-height: 0; overflow-y: auto; }
.wd-ev-row {
  padding: 6px 10px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); cursor: pointer;
  transition: background 90ms ease;
}
.wd-ev-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.wd-ev-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.wd-ev-time { font-size: 10px; color: var(--dsw-alias-label-tertiary); flex: none; }
.wd-ev-src {
  font-size: 10px; padding: 0 5px; height: 16px; line-height: 16px; border-radius: 3px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); flex: none;
}
.wd-ev-name { font-size: 11px; font-weight: 500; color: var(--dsw-alias-label-primary); flex: none; }
.wd-ev-summary {
  margin-top: 2px; font-size: 11px; color: var(--dsw-alias-label-secondary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.wd-ev-row[data-open="true"] .wd-ev-summary { white-space: normal; word-break: break-word; }
`;
					document.head.appendChild(style);
				}

				async function debugFetch(path, body) {
					const res = await fetch(path, {
						method: body === undefined ? "GET" : "POST",
						headers: body === undefined
							? { "x-whale-debug": "1" }
							: { "x-whale-debug": "1", "content-type": "application/json" },
						...(body === undefined ? {} : { body: JSON.stringify(body) }),
					});
					const text = await res.text();
					try {
						return { ok: res.ok, status: res.status, data: JSON.parse(text) };
					} catch {
						return { ok: res.ok, status: res.status, data: text };
					}
				}

				function RuntimeIcon({ size = 16 }) {
					return h(
						"svg",
						{ width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" },
						h("rect", { x: 2, y: 2.5, width: 12, height: 11, rx: 2 }),
						h("path", { d: "M5 6.5h6M5 9.5h3.5" }),
					);
				}

				function PulseIcon({ size = 15 }) {
					return h(
						"svg",
						{ width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" },
						h("path", { d: "M1.5 8h2.8l1.6-4.2 2.4 8.4 1.8-4.2h4.4" }),
					);
				}

				function EventStreamPanel() {
					const [events, setEvents] = useState([]);
					const [connected, setConnected] = useState(false);
					const [paused, setPaused] = useState(false);
					const [sourceFilter, setSourceFilter] = useState("all");
					const [domainFilter, setDomainFilter] = useState("all");
					const [query, setQuery] = useState("");
					const [expandedSeq, setExpandedSeq] = useState(null);
					const pausedRef = useRef(false);
					pausedRef.current = paused;

					useEffect(() => {
						const es = new EventSource("/whale-debug/events");
						es.onopen = () => setConnected(true);
						es.onerror = () => setConnected(false);
						es.addEventListener("snapshot", (ev) => {
							try {
								const parsed = JSON.parse(ev.data);
								if (Array.isArray(parsed?.events)) setEvents(parsed.events);
							} catch {}
						});
						es.addEventListener("debug_event", (ev) => {
							if (pausedRef.current) return;
							try {
								const entry = JSON.parse(ev.data);
								setEvents((prev) => [...prev.slice(-499), entry]);
							} catch {}
						});
						return () => es.close();
					}, []);

					const filtered = useMemo(() => {
						const q = query.trim().toLowerCase();
						return events.filter((e) => {
							if (sourceFilter !== "all" && e.source !== sourceFilter) return false;
							if (domainFilter !== "all" && e.domain !== domainFilter) return false;
							if (q) {
								const hay = `${e.source} ${e.domain} ${e.event} ${e.summary} ${JSON.stringify(e.data || "")}`.toLowerCase();
								if (!hay.includes(q)) return false;
							}
							return true;
						}).slice().reverse();
					}, [events, sourceFilter, domainFilter, query]);

					const clearAll = async () => {
						await debugFetch("/whale-debug/events/clear", {});
						setEvents([]);
					};

					const dotClass = (level) => level === "error" ? "wd-dot wd-dot-err" : level === "warn" ? "wd-dot wd-dot-warn" : "wd-dot wd-dot-ok";

					return h(
						"div",
						{ className: "wd-ev-root" },
						h(
							"div",
							{ className: "wd-ev-toolbar" },
							h(
								"div",
								{ className: "wd-ev-bar-row" },
								h(
									"div",
									{ style: { display: "flex", alignItems: "center", gap: "6px", fontWeight: 500 } },
									h("span", { className: connected ? "wd-dot wd-dot-ok" : "wd-dot wd-dot-err" }),
									h("span", null, `Events`),
									h("span", { className: "wd-subtitle wd-mono" }, `${filtered.length}/${events.length}`),
								),
								h(
									"div",
									{ style: { display: "flex", gap: "4px" } },
									h("button", { type: "button", className: "wd-btn wd-btn-ghost wd-btn-sm", onClick: () => setPaused((v) => !v) }, paused ? "Resume" : "Pause"),
									h("button", { type: "button", className: "wd-btn wd-btn-ghost wd-btn-sm", onClick: clearAll }, "Clear"),
								),
							),
							h(
								"div",
								{ className: "wd-ev-bar-row" },
								h("input", {
									type: "text",
									className: "wd-input",
									value: query,
									onChange: (e) => setQuery(e.target.value),
									placeholder: "Filter events…",
									style: { flex: 1, minWidth: 0, height: "24px", fontSize: "11px" },
								}),
								h(
									"select",
									{
										className: "wd-select",
										value: sourceFilter,
										onChange: (e) => setSourceFilter(e.target.value),
										style: { height: "24px", fontSize: "11px", padding: "0 6px" },
									},
									["all", "host", "gateway", "client"].map((s) => h("option", { key: s, value: s }, s === "all" ? "All sources" : s)),
								),
								h(
									"select",
									{
										className: "wd-select",
										value: domainFilter,
										onChange: (e) => setDomainFilter(e.target.value),
										style: { height: "24px", fontSize: "11px", padding: "0 6px" },
									},
									["all", "head", "memory", "routine", "worker", "goal", "approval", "gateway", "pet", "feed", "learning", "dream", "system"].map((d) =>
										h("option", { key: d, value: d }, d === "all" ? "All domains" : d),
									),
								),
							),
						),
						h(
							"div",
							{ className: "wd-ev-list" },
							filtered.length === 0
								? h("div", { className: "wd-empty" }, "No matching events yet.")
								: filtered.map((ev) => {
										const isOpen = expandedSeq === ev.seq;
										const time = String(ev.at || "").slice(11, 23);
										return h(
											"div",
											{
												key: ev.seq,
												className: "wd-ev-row",
												"data-open": isOpen ? "true" : "false",
												onClick: () => setExpandedSeq(isOpen ? null : ev.seq),
											},
											h(
												"div",
												{ className: "wd-ev-line" },
												h("span", { className: dotClass(ev.level) }),
												h("span", { className: "wd-ev-time wd-mono" }, time),
												h("span", { className: "wd-ev-src" }, ev.source),
												h("span", { className: "wd-ev-name wd-mono" }, String(ev.event || "").startsWith(`${ev.domain}:`) ? ev.event : `${ev.domain}:${ev.event}`),
											),
											h("div", { className: "wd-ev-summary" }, ev.summary || "(no summary)"),
											isOpen && ev.data !== undefined
												? h("pre", { className: "wd-pre", style: { marginTop: "6px", maxHeight: "220px" } }, JSON.stringify(ev.data, null, 2))
												: null,
										);
									}),
						),
					);
				}

				function WhaleRuntimePage() {
					const [tab, setTab] = useState("memory");
					const [panelInputs, setPanelInputs] = useState({});
					const [panelSelected, setPanelSelected] = useState({});
					const [panelDrafts, setPanelDrafts] = useState({});
					const [state, setState] = useState(null);
					const [loading, setLoading] = useState(true);
					const [busyAction, setBusyAction] = useState("");
					const [banner, setBanner] = useState(null);

					// Memory editor state
					const [hotDraft, setHotDraft] = useState("");
					const [hotDirty, setHotDirty] = useState(false);
					const [selectedNote, setSelectedNote] = useState(0);
					const [noteKind, setNoteKind] = useState("fact");
					const [noteText, setNoteText] = useState("");

					// Goals editor state
					const [goalTitle, setGoalTitle] = useState("");
					const [goalPath, setGoalPath] = useState("/tmp");

					// Pet controls state
					const [petMood, setPetMood] = useState("happy");
					const [petText, setPetText] = useState("");

					const hotDirtyRef = useRef(false);
					hotDirtyRef.current = hotDirty;

					const refresh = async () => {
						setLoading(true);
						const res = await debugFetch("/whale-debug/state");
						if (res.ok && res.data?.ok) {
							setState(res.data);
							if (!hotDirtyRef.current) {
								setHotDraft(res.data?.memory?.hot?.content || "");
							}
						}
						setLoading(false);
					};

					useEffect(() => {
						void refresh();
						const id = setInterval(() => void refresh(), 5000);
						return () => clearInterval(id);
					}, []);

					const runAction = async (action, params = {}, label = action) => {
						setBusyAction(action);
						const res = await debugFetch("/whale-debug/action", { action, params });
						setBusyAction("");
						const out = res.data?.result?.output || res.data?.result;
						const ok = Boolean(res.ok && res.data?.ok !== false && !res.data?.result?.error);
						const detail = res.data?.error
							|| res.data?.result?.error
							|| (out?.skipped ? `Skipped (${out.reason || "no-op"})` : null)
							|| (typeof out?.added === "number" ? `ok (+${out.added} notes${out.hotUpdated ? ", MEMORY.md updated" : ""})` : null)
							|| (res.data?.result?.goal_id ? `Goal ${res.data.result.goal_id}` : null)
							|| (res.data?.result?.id ? `ID ${res.data.result.id}` : null)
							|| (ok ? "Done" : `HTTP ${res.status}`);
						setBanner({ ok, text: `${label}: ${detail}`, at: new Date().toISOString().slice(11, 19) });
						if (ok && action === "memory.saveHot") setHotDirty(false);
						if (ok && action === "memory.appendNote") setNoteText("");
						if (ok && action === "goal.create") setGoalTitle("");
						await refresh();
					};

					const pluginPanels = Array.isArray(state?.panels) ? state.panels : [];
					const tabs = [
						{ id: "memory", label: "Memory" },
						{ id: "head", label: "HEAD & Routines" },
						{ id: "goals", label: "Goals & Sandbox" },
						{ id: "gateway", label: "Gateway & Surfaces" },
						...pluginPanels.map((p) => ({ id: `panel:${p.id}`, label: p.title || p.id })),
					];

					const renderPluginPanel = (panel) => {
						if (!panel) return h("div", { className: "wd-empty" }, "Panel unavailable.");
						const snap = panel.snapshot && typeof panel.snapshot === "object" ? panel.snapshot : {};
						const actions = Array.isArray(panel.actions) ? panel.actions : [];
						const editor = snap.editor && typeof snap.editor === "object" ? snap.editor : null;
						const browser = snap.browser && typeof snap.browser === "object" ? snap.browser : null;
						const saveActionId = editor?.saveAction || "";
						const headerActions = actions.filter((a) => a.id !== saveActionId);
						const allRuns = Array.isArray(state?.head?.routineRuns) ? state.head.routineRuns : [];
						const domainRuns = panel.routinePrefix
							? allRuns.filter((r) => String(r.key || "").startsWith(panel.routinePrefix))
							: [];

						const renderActionButtons = (acts) =>
							acts.map((act) => {
								const params = Array.isArray(act.params) ? act.params : [];
								const curVals = panelInputs[act.id] || {};
								const buildPayload = () => {
									const out = {};
									for (const p of params) out[p.name] = curVals[p.name] !== undefined ? curVals[p.name] : p.default;
									return out;
								};
								return h(
									"span",
									{ key: act.id, style: { display: "inline-flex", alignItems: "center", gap: "6px" } },
									params.map((p) =>
										h("input", {
											key: p.name,
											className: "wd-input",
											value: curVals[p.name] !== undefined ? String(curVals[p.name]) : String(p.default ?? ""),
											placeholder: p.label || p.name,
											onChange: (e) =>
												setPanelInputs((prev) => ({
													...prev,
													[act.id]: { ...(prev[act.id] || {}), [p.name]: e.target.value },
												})),
											style: { width: "160px" },
										}),
									),
									h(
										"button",
										{
											type: "button",
											className: "wd-btn",
											disabled: Boolean(busyAction),
											onClick: () => runAction(act.id, buildPayload(), act.label),
										},
										act.label,
									),
								);
							});

						const editorDraft = panelDrafts[panel.id] !== undefined ? panelDrafts[panel.id] : String(editor?.content ?? "");
						const editorDirty = editor ? editorDraft !== String(editor.content ?? "") : false;
						const items = Array.isArray(browser?.items) ? browser.items : [];
						const selIdx = Number(panelSelected[panel.id] || 0);
						const activeItem = items[selIdx] || items[0] || null;

						return h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: "16px" } },
							editor
								? h(
										"div",
										{ className: "wd-section" },
										h(
											"div",
											{ className: "wd-section-head" },
											h(
												"div",
												{ className: "wd-section-title" },
												editor.title || panel.title,
												editor.meta ? h("span", { className: "wd-section-meta" }, editor.meta) : null,
											),
											h(
												"div",
												{ style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
												renderActionButtons(headerActions),
												saveActionId
													? h(
															"button",
															{
																type: "button",
																className: "wd-btn wd-btn-primary",
																disabled: Boolean(busyAction) || !editorDirty,
																onClick: async () => {
																	await runAction(saveActionId, { content: editorDraft }, `Save ${editor.title || panel.title}`);
																	setPanelDrafts((prev) => {
																		const next = { ...prev };
																		delete next[panel.id];
																		return next;
																	});
																},
															},
															"Save",
														)
													: null,
											),
										),
										h(
											"div",
											{ className: "wd-section-body" },
											h("textarea", {
												className: "wd-textarea",
												readOnly: Boolean(editor.readOnly),
												value: editorDraft,
												onChange: (e) => setPanelDrafts((prev) => ({ ...prev, [panel.id]: e.target.value })),
												style: { minHeight: "180px" },
											}),
										),
									)
								: headerActions.length > 0
									? h(
											"div",
											{ className: "wd-section" },
											h(
												"div",
												{ className: "wd-section-head" },
												h("div", { className: "wd-section-title" }, panel.title),
												h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, renderActionButtons(headerActions)),
											),
										)
									: null,
							browser
								? h(
										"div",
										{ className: "wd-section" },
										h(
											"div",
											{ className: "wd-section-head" },
											h("div", { className: "wd-section-title" }, browser.title || "Items", h("span", { className: "wd-section-meta" }, `${items.length}`)),
										),
										items.length === 0
											? h("div", { className: "wd-empty" }, browser.empty || "No items yet.")
											: h(
													"div",
													{ className: "wd-split" },
													h(
														"div",
														{ className: "wd-split-list" },
														items.map((it, idx) =>
															h(
																"button",
																{
																	key: it.key || idx,
																	type: "button",
																	className: "wd-split-item",
																	"data-active": idx === (items[selIdx] ? selIdx : 0) ? "true" : "false",
																	onClick: () => setPanelSelected((prev) => ({ ...prev, [panel.id]: idx })),
																},
																h("div", null, it.label),
																it.meta ? h("div", { style: { fontSize: "11px", opacity: 0.65, marginTop: "2px" } }, it.meta) : null,
															),
														),
													),
													h(
														"pre",
														{ className: "wd-split-view", style: { margin: 0, whiteSpace: "pre-wrap", fontSize: "12px", lineHeight: 1.6 } },
														activeItem?.content || "(empty)",
													),
												),
									)
								: null,
							panel.routinePrefix
								? h(
										"div",
										{ className: "wd-section" },
										h("div", { className: "wd-section-head" }, h("div", { className: "wd-section-title" }, `${panel.title} Routine Runs`, h("span", { className: "wd-section-meta" }, `${domainRuns.length}`))),
										domainRuns.length === 0
											? h("div", { className: "wd-empty" }, `No ${panel.title.toLowerCase()} routine runs recorded yet.`)
											: h(
													"div",
													{ className: "wd-section-body", style: { display: "flex", flexDirection: "column", gap: "6px" } },
													domainRuns.slice(0, 15).map((r, i) =>
														h(
															"div",
															{ key: `${r.key}-${r.startedAt}-${i}`, style: { display: "flex", justifyContent: "space-between", gap: "12px", fontSize: "12px" } },
															h("span", null, `${r.key} (${r.trigger || "manual"}) · ${r.status}${r.error ? ` — ${r.error}` : ""}`),
															h("span", { style: { opacity: 0.65 } }, `${String(r.finishedAt || r.startedAt || "").slice(11, 19)} · ${r.durationMs ?? 0}ms`),
														),
													),
												),
									)
								: null,
							!editor && !browser
								? h(
										"div",
										{ className: "wd-section" },
										h("div", { className: "wd-section-head" }, h("div", { className: "wd-section-title" }, `${panel.title} State`)),
										h(
											"div",
											{ className: "wd-section-body" },
											h("pre", { style: { margin: 0, fontSize: "12px", lineHeight: 1.5, overflow: "auto", maxHeight: "480px", whiteSpace: "pre-wrap" } }, JSON.stringify(snap, null, 2)),
										),
									)
								: null,
						);
					};

					const renderMemory = () => {
						const m = state?.memory || {};
						const hot = m.hot || {};
						const notes = Array.isArray(m.notes) ? m.notes : [];
						const topics = Array.isArray(m.topics) ? m.topics : [];
						const runs = Array.isArray(m.runs) ? m.runs : [];
						const items = [
							...notes.map((n) => ({ key: `note:${n.name}`, label: n.name, content: n.content })),
							...topics.map((t) => ({ key: `topic:${t.slug}`, label: `topics/${t.name}`, content: t.content })),
						];
						const activeItem = items[selectedNote] || items[0] || null;

						return h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: "16px" } },
							h(
								"div",
								{ className: "wd-section" },
								h(
									"div",
									{ className: "wd-section-head" },
									h(
										"div",
										{ className: "wd-section-title" },
										"MEMORY.md",
										h("span", { className: "wd-badge wd-mono" }, `${hot.lines ?? 0} / 300 lines`),
										hotDirty ? h("span", { className: "wd-badge" }, "Unsaved") : null,
									),
									h(
										"div",
										{ style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
										h("button", { type: "button", className: "wd-btn", disabled: Boolean(busyAction), onClick: () => runAction("routine.run", { key: "memory:capture" }, "memory:capture") }, "Run capture"),
										h("button", { type: "button", className: "wd-btn", disabled: Boolean(busyAction), onClick: () => runAction("routine.run", { key: "memory:semantic" }, "memory:semantic") }, "Run semantic"),
										h(
											"button",
											{
												type: "button",
												className: hotDirty ? "wd-btn wd-btn-primary" : "wd-btn",
												disabled: !hotDirty || Boolean(busyAction),
												onClick: () => runAction("memory.saveHot", { content: hotDraft }, "Save MEMORY.md"),
											},
											"Save",
										),
									),
								),
								h(
									"div",
									{ className: "wd-section-body" },
									h("textarea", {
										className: "wd-textarea",
										rows: 9,
										value: hotDraft,
										onChange: (e) => {
											setHotDraft(e.target.value);
											setHotDirty(true);
										},
									}),
								),
							),
							h(
								"div",
								{ className: "wd-section" },
								h(
									"div",
									{ className: "wd-section-head" },
									h("div", { className: "wd-section-title" }, "Notes & Topics", h("span", { className: "wd-section-meta" }, `${notes.length} notes · ${topics.length} topics`)),
									h(
										"div",
										{ style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } },
										h(
											"select",
											{ className: "wd-select", value: noteKind, onChange: (e) => setNoteKind(e.target.value) },
											["fact", "pref", "event", "todo"].map((k) => h("option", { key: k, value: k }, k)),
										),
										h("input", {
											className: "wd-input",
											value: noteText,
											onChange: (e) => setNoteText(e.target.value),
											placeholder: "Append a daily note…",
											style: { width: "220px" },
											onKeyDown: (e) => {
												if (e.key === "Enter" && noteText.trim()) void runAction("memory.appendNote", { kind: noteKind, text: noteText }, "Append note");
											},
										}),
										h(
											"button",
											{
												type: "button",
												className: "wd-btn",
												disabled: !noteText.trim() || Boolean(busyAction),
												onClick: () => runAction("memory.appendNote", { kind: noteKind, text: noteText }, "Append note"),
											},
											"Append",
										),
									),
								),
								h(
									"div",
									{ className: "wd-section-body" },
									items.length === 0
										? h("div", { className: "wd-empty" }, "No daily notes or topics yet. Append one above or run memory:capture.")
										: h(
												"div",
												{ className: "wd-split" },
												h(
													"div",
													{ style: { display: "flex", flexDirection: "column", gap: "2px", borderRight: "0.5px solid var(--dsw-alias-border-l2)", paddingRight: "8px" } },
													items.map((it, idx) =>
														h(
															"button",
															{
																key: it.key,
																type: "button",
																className: "wd-note-item wd-mono",
																"data-active": (selectedNote === idx || (!items[selectedNote] && idx === 0)) ? "true" : "false",
																onClick: () => setSelectedNote(idx),
															},
															it.label,
														),
													),
												),
												h("pre", { className: "wd-pre", style: { maxHeight: "220px" } }, activeItem?.content || "(empty)"),
											),
								),
							),
							h(
								"div",
								{ className: "wd-section" },
								h("div", { className: "wd-section-head" }, h("div", { className: "wd-section-title" }, "Memory Routine Runs", h("span", { className: "wd-section-meta" }, `${runs.length}`))),
								runs.length === 0
									? h("div", { className: "wd-empty" }, "No memory routine runs recorded yet.")
									: h(
											"div",
											{ className: "wd-list" },
											runs.slice(0, 8).map((r, i) =>
												h(
													"div",
													{ key: `${r.key}-${r.startedAt || i}`, className: "wd-row" },
													h(
														"div",
														{ style: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 } },
														h("span", { className: r.error ? "wd-dot wd-dot-err" : r.output?.skipped ? "wd-dot wd-dot-warn" : "wd-dot wd-dot-ok" }),
														h("span", { className: "wd-mono", style: { fontWeight: 500 } }, r.key),
														h("span", { className: "wd-subtitle" }, `${r.trigger || ""} · ${r.durationMs ?? 0}ms`),
													),
													h(
														"div",
														{ style: { display: "flex", alignItems: "center", gap: "8px" } },
														h(
															"span",
															{ className: "wd-subtitle wd-mono" },
															r.error ? String(r.error) : r.output?.skipped ? `skipped: ${r.output.reason}` : (r.output?.sessionId || "ok"),
														),
														r.output?.sessionId
															? h("button", { type: "button", className: "wd-btn wd-btn-sm", onClick: () => ctx.uiWorkspace?.openSession?.(r.output.sessionId) }, "Open")
															: null,
													),
												),
											),
										),
							),
						);
					};

					const renderHead = () => {
						const hd = state?.head || {};
						const snap = hd.snapshot || {};
						const policy = hd.policy || {};
						const keys = Array.isArray(hd.routineKeys) ? hd.routineKeys : [];
						const runs = Array.isArray(hd.routineRuns) ? hd.routineRuns : [];
						const chain = Array.isArray(snap.chain) ? snap.chain : [];
						const currentSid = snap.currentSessionId || "";

						return h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: "16px" } },
							h(
								"div",
								{ className: "wd-section" },
								h(
									"div",
									{ className: "wd-section-head" },
									h("div", { className: "wd-section-title" }, "HEAD Session & Rotation Policy"),
									h(
										"div",
										{ style: { display: "flex", gap: "6px" } },
										currentSid
											? h("button", { type: "button", className: "wd-btn", onClick: () => ctx.uiWorkspace?.openSession?.(currentSid) }, "Open Session")
											: null,
										h("button", { type: "button", className: "wd-btn", disabled: Boolean(busyAction), onClick: () => runAction("head.rotate", { reason: "debug_manual" }, "Rotate HEAD") }, "Rotate HEAD"),
									),
								),
								h(
									"div",
									{ className: "wd-section-body" },
									h(
										"div",
										{ className: "wd-kv-grid" },
										h("div", { className: "wd-kv" }, h("div", { className: "wd-kv-label" }, "Current Session"), h("div", { className: "wd-kv-value wd-mono" }, currentSid || "(none)")),
										h("div", { className: "wd-kv" }, h("div", { className: "wd-kv-label" }, "Idle Limit"), h("div", { className: "wd-kv-value wd-mono" }, `${Math.round((policy.idleLimitMs || 0) / 3600000)}h`)),
										h("div", { className: "wd-kv" }, h("div", { className: "wd-kv-label" }, "Token Limit"), h("div", { className: "wd-kv-value wd-mono" }, String(policy.tokenLimit ?? 50000))),
										h("div", { className: "wd-kv" }, h("div", { className: "wd-kv-label" }, "Day Boundary"), h("div", { className: "wd-kv-value wd-mono" }, `0${policy.dayBoundaryHour ?? 4}:00`)),
									),
									chain.length > 0
										? h(
												"div",
												{ className: "wd-list", style: { borderTop: "0.5px solid var(--dsw-alias-border-l2)", marginTop: "4px" } },
												chain.slice(-5).reverse().map((item, idx) =>
													h(
														"div",
														{ key: item.sessionId || idx, className: "wd-row" },
														h("span", { className: "wd-mono" }, item.sessionId || String(item)),
														h("span", { className: "wd-subtitle" }, item.reason || item.startedAt || ""),
													),
												),
											)
										: null,
								),
							),
							h(
								"div",
								{ className: "wd-section" },
								h("div", { className: "wd-section-head" }, h("div", { className: "wd-section-title" }, "Registered Routines", h("span", { className: "wd-section-meta" }, `${keys.length}`))),
								keys.length === 0
									? h("div", { className: "wd-empty" }, "No routines registered.")
									: h(
											"div",
											{ className: "wd-list" },
											keys.map((k) => {
												const last = runs.find((r) => r.key === k);
												return h(
													"div",
													{ key: k, className: "wd-row wd-row-hover" },
													h(
														"div",
														{ style: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0 } },
														h("span", { className: !last ? "wd-dot wd-dot-muted" : last.error ? "wd-dot wd-dot-err" : last.output?.skipped ? "wd-dot wd-dot-warn" : "wd-dot wd-dot-ok" }),
														h("span", { className: "wd-mono", style: { fontWeight: 500 } }, k),
														last ? h("span", { className: "wd-subtitle" }, `${last.trigger || "run"} · ${last.durationMs ?? 0}ms · ${last.output?.skipped ? `skipped (${last.output.reason})` : last.error || "ok"}`) : h("span", { className: "wd-subtitle" }, "Never run in this process"),
													),
													h("button", { type: "button", className: "wd-btn wd-btn-sm", disabled: Boolean(busyAction), onClick: () => runAction("routine.run", { key: k }, k) }, "Run now"),
												);
											}),
										),
							),
						);
					};

					const renderGoals = () => {
						const g = state?.goals || {};
						const active = Array.isArray(g.active) ? g.active : [];
						const granted = Array.isArray(g.grantedPaths) ? g.grantedPaths : [];

						return h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: "16px" } },
							h(
								"div",
								{ className: "wd-section" },
								h(
									"div",
									{ className: "wd-section-head" },
									h("div", { className: "wd-section-title" }, "Sandbox Writable Roots", h("span", { className: "wd-section-meta" }, `${granted.length} granted`)),
									h(
										"div",
										{ style: { display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" } },
										h("input", { className: "wd-input", value: goalTitle, onChange: (e) => setGoalTitle(e.target.value), placeholder: "Goal title", style: { width: "160px" } }),
										h("input", { className: "wd-input wd-mono", value: goalPath, onChange: (e) => setGoalPath(e.target.value), placeholder: "/abs/path", style: { width: "180px" } }),
										h(
											"button",
											{
												type: "button",
												className: "wd-btn wd-btn-primary",
												disabled: Boolean(busyAction),
												onClick: () => runAction("goal.create", { title: goalTitle.trim() || "Debug Sandbox Goal", paths: goalPath.trim() ? [goalPath.trim()] : [] }, "Create Goal"),
											},
											"Create & Grant",
										),
									),
								),
								granted.length === 0
									? h("div", { className: "wd-empty" }, "No Goal.paths granted to current HEAD session yet.")
									: h(
											"div",
											{ className: "wd-list" },
											granted.map((p) =>
												h(
													"div",
													{ key: p, className: "wd-row" },
													h("span", { className: "wd-mono" }, p),
													h("span", { className: "wd-badge" }, "writable"),
												),
											),
										),
							),
							h(
								"div",
								{ className: "wd-section" },
								h("div", { className: "wd-section-head" }, h("div", { className: "wd-section-title" }, "Active Goals", h("span", { className: "wd-section-meta" }, `${active.length}`))),
								active.length === 0
									? h("div", { className: "wd-empty" }, "No active goals.")
									: h(
											"div",
											{ className: "wd-list" },
											active.map((goal) =>
												h(
													"div",
													{ key: goal.goal_id, className: "wd-row wd-row-hover" },
													h(
														"div",
														{ style: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 } },
														h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, h("span", { style: { fontWeight: 500 } }, goal.title), h("span", { className: "wd-subtitle wd-mono" }, goal.goal_id)),
														h(
															"div",
															{ style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
															...(goal.paths || []).map((p) => h("span", { key: p, className: "wd-badge wd-mono" }, p)),
															(goal.scheduleIds || []).length > 0 ? h("span", { className: "wd-badge" }, `${goal.scheduleIds.length} schedules`) : null,
														),
													),
													h("button", { type: "button", className: "wd-btn wd-btn-danger wd-btn-sm", disabled: Boolean(busyAction), onClick: () => runAction("goal.done", { goal_id: goal.goal_id }, `Close ${goal.goal_id}`) }, "Mark Done"),
												),
											),
										),
							),
						);
					};

					const renderGateway = () => {
						const gw = state?.gateway || {};
						const status = gw.status || {};
						const presence = gw.presence || {};
						const pending = Array.isArray(gw.pendingApprovals) ? gw.pendingApprovals : [];
						const rawChannels = Array.isArray(status.channels) ? status.channels : Object.entries(status.channels || {}).map(([k, v]) => (typeof v === "object" && v ? { id: k, ...v } : { id: k }));
						const channels = rawChannels.map((c) => (typeof c === "string" ? c : c?.id || c?.channelId || c?.name || "channel"));

						return h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: "16px" } },
							h(
								"div",
								{ className: "wd-section" },
								h(
									"div",
									{ className: "wd-section-head" },
									h(
										"div",
										{ className: "wd-section-title" },
										h("span", { className: gw.connected ? "wd-dot wd-dot-ok" : "wd-dot wd-dot-err" }),
										"Gateway & Surfaces",
										h("span", { className: "wd-section-meta" }, gw.connected ? "Connected" : "Offline"),
									),
								),
								h(
									"div",
									{ className: "wd-section-body" },
									h(
										"div",
										{ className: "wd-kv-grid" },
										h("div", { className: "wd-kv" }, h("div", { className: "wd-kv-label" }, "Status"), h("div", { className: "wd-kv-value" }, gw.connected ? "Online" : "Offline")),
										h("div", { className: "wd-kv" }, h("div", { className: "wd-kv-label" }, "Channels"), h("div", { className: "wd-kv-value wd-mono" }, channels.length ? channels.join(", ") : "(none)")),
										h("div", { className: "wd-kv" }, h("div", { className: "wd-kv-label" }, "Presence"), h("div", { className: "wd-kv-value" }, presence.state || presence.status || (presence.active ? "active" : "idle"))),
										h("div", { className: "wd-kv" }, h("div", { className: "wd-kv-label" }, "Pending Approvals"), h("div", { className: "wd-kv-value wd-mono" }, String(pending.length))),
									),
								),
							),
							h(
								"div",
								{ className: "wd-section" },
								h(
									"div",
									{ className: "wd-section-head" },
									h("div", { className: "wd-section-title" }, "Approval Bridge", h("span", { className: "wd-section-meta" }, `${pending.length} pending`)),
									h("button", { type: "button", className: "wd-btn", disabled: Boolean(busyAction), onClick: () => runAction("approval.test", {}, "Send Test Approval") }, "Send Test Approval"),
								),
								pending.length === 0
									? h("div", { className: "wd-empty" }, "No pending approvals. Click \"Send Test Approval\" to verify bidirectional callbacks.")
									: h(
											"div",
											{ className: "wd-list" },
											pending.map((item) =>
												h(
													"div",
													{ key: item.id, className: "wd-row" },
													h(
														"div",
														{ style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 } },
														h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, h("span", { className: "wd-badge wd-mono" }, item.tool || "tool"), h("span", { className: "wd-mono", style: { fontWeight: 500 } }, item.id)),
														h("div", { className: "wd-subtitle" }, item.summary || ""),
													),
													h(
														"div",
														{ style: { display: "flex", gap: "6px" } },
														h("button", { type: "button", className: "wd-btn wd-btn-primary wd-btn-sm", disabled: Boolean(busyAction), onClick: () => runAction("approval.resolve", { id: item.id, decision: "allowed-once" }, "Allow") }, "Allow"),
														h("button", { type: "button", className: "wd-btn wd-btn-danger wd-btn-sm", disabled: Boolean(busyAction), onClick: () => runAction("approval.resolve", { id: item.id, decision: "rejected" }, "Reject") }, "Reject"),
													),
												),
											),
										),
							),
							h(
								"div",
								{ className: "wd-section" },
								h("div", { className: "wd-section-head" }, h("div", { className: "wd-section-title" }, "Pet & Surface Controls")),
								h(
									"div",
									{ className: "wd-section-body" },
									h(
										"div",
										{ style: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" } },
										h(
											"select",
											{ className: "wd-select", value: petMood, onChange: (e) => setPetMood(e.target.value) },
											["happy", "peek", "thinking", "curious", "sleepy"].map((m) => h("option", { key: m, value: m }, `mood: ${m}`)),
										),
										h("input", {
											className: "wd-input",
											value: petText,
											onChange: (e) => setPetText(e.target.value),
											placeholder: "Optional bubble text…",
											style: { flex: 1, minWidth: "180px" },
										}),
										h("button", { type: "button", className: "wd-btn wd-btn-primary", disabled: Boolean(busyAction), onClick: () => runAction("pet.cue", { mood: petMood, text: petText.trim() || undefined }, `Pet cue (${petMood})`) }, "Send Cue"),
										h("button", { type: "button", className: "wd-btn", disabled: Boolean(busyAction), onClick: () => runAction("pet.interact", { kind: "pet", zone: "head" }, "Pet Head") }, "Simulate Pet"),
										h("button", { type: "button", className: "wd-btn", disabled: Boolean(busyAction), onClick: () => runAction("pet.interact", { kind: "poke", zone: "body" }, "Poke") }, "Simulate Poke"),
									),
								),
							),
						);
					};

					return h(
						"div",
						{ className: "wd-page" },
						h(
							"div",
							{ className: "wd-container" },
							h(
								"div",
								{ className: "wd-header" },
								h(
									"div",
									{ className: "wd-title-group" },
									h("h1", { className: "wd-title" }, "Whale Runtime"),
									h("span", { className: "wd-subtitle" }, loading ? "Refreshing…" : `Updated ${String(state?.at || "").slice(11, 19)}`),
								),
								h("button", { type: "button", className: "wd-btn", disabled: loading, onClick: refresh }, "Refresh"),
							),
							h(
								"div",
								{ className: "wd-tabs" },
								tabs.map((t) =>
									h(
										"button",
										{
											key: t.id,
											type: "button",
											className: "wd-tab",
											"data-active": tab === t.id ? "true" : "false",
											onClick: () => setTab(t.id),
										},
										t.label,
									),
								),
							),
							banner
								? h(
										"div",
										{ className: "wd-banner", "data-ok": banner.ok ? "true" : "false" },
										h("span", null, `[${banner.at}] ${banner.text}`),
										h("button", { type: "button", className: "wd-btn wd-btn-ghost wd-btn-sm", onClick: () => setBanner(null) }, "Dismiss"),
									)
								: null,
							tab === "memory"
								? renderMemory()
								: tab === "head"
									? renderHead()
									: tab === "goals"
										? renderGoals()
										: tab === "gateway"
											? renderGateway()
											: renderPluginPanel(pluginPanels.find((p) => `panel:${p.id}` === tab)),
						),
					);
				}

				// Slot 1: Left Sidebar Global Entry -> Whale Runtime (4 functional domains, Data + Control planes).
				ctx.inject(["slots"], (scoped) => {
					const PANEL_ID = "whale-runtime";
					const d1 = scoped.slots.inject("sidebar.panellist", () =>
						scoped.slots.register(
							{ name: "sidebar.panellist", id: PANEL_ID, order: 20, label: () => "Whale Runtime" },
							() => h(RuntimeIcon, { size: 16 }),
						),
					);
					const d2 = scoped.slots.inject("main", () =>
						scoped.slots.register(
							{ name: "main", key: PANEL_ID },
							WhaleRuntimePage,
						),
					);
					return () => {
						if (typeof d1 === "function") d1();
						if (typeof d2 === "function") d2();
					};
				});

				// Slot 2: Right Sidebar Dock Tab -> Events (unified Host + Gateway + Client visual debugger).
				ctx.inject(["slots", "sidebarRightTabs"], (scoped) => {
					const TAB_ID = "whale-events";
					const dType = scoped.sidebarRightTabs.register({
						id: TAB_ID,
						kind: TAB_ID,
						multiple: false,
						priority: "builtin",
						title: () => "Events",
						guide: [
							{
								id: "open",
								order: 30,
								title: () => "Whale Event Stream",
								description: () => "Live Host, Gateway & Pet event debugger",
								icon: () => h(PulseIcon, { size: 16 }),
							},
						],
					});
					const dPane = scoped.slots.inject("sidebar.right.pane.tab", () =>
						scoped.slots.register({ name: "sidebar.right.pane.tab", key: TAB_ID }, EventStreamPanel),
					);
					const dTitle = scoped.slots.inject("sidebar.right.pane.tab.title", () =>
						scoped.slots.register(
							{ name: "sidebar.right.pane.tab.title", key: TAB_ID },
							() => h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, h(PulseIcon, { size: 14 }), "Events"),
						),
					);
					return () => {
						if (typeof dType === "function") dType();
						if (typeof dPane === "function") dPane();
						if (typeof dTitle === "function") dTitle();
					};
				});
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
