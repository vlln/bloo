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
				return typeof entry?.title === "string" && entry.title.startsWith("🐋");
			});
			if (tagged) return tagged;
			const headPrefixed = ids.find((id) => id.startsWith("whale-head-"));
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

			// --- Native DSH Debug Console: Right Sidebar (Event Stream) + Left Nav (Whale Runtime) ---
			let React;
			try {
				React = require("react");
			} catch {
				React = null;
			}
			if (React && typeof React.createElement === "function") {
				const h = React.createElement;
				const { useEffect, useMemo, useRef, useState } = React;

				const UI = {
					border: "1px solid var(--dsw-border-primary, rgba(148,163,184,0.22))",
					cardBg: "var(--dsw-bg-secondary, rgba(148,163,184,0.08))",
					muted: "var(--dsw-text-secondary, rgba(148,163,184,0.85))",
					mono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
				};

				const SOURCE_COLORS = {
					host: "#38bdf8",
					gateway: "#a78bfa",
					client: "#34d399",
				};

				const LEVEL_COLORS = {
					info: "#94a3b8",
					warn: "#f59e0b",
					error: "#ef4444",
				};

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

				function WhaleGlyph({ size = 16 }) {
					return h(
						"span",
						{ style: { fontSize: `${size}px`, lineHeight: 1, display: "inline-flex", alignItems: "center", justifyContent: "center" } },
						"🐋",
					);
				}

				function Pill({ label, active, color, onClick }) {
					return h(
						"button",
						{
							type: "button",
							onClick,
							style: {
								padding: "2px 8px",
								borderRadius: "999px",
								fontSize: "11px",
								cursor: "pointer",
								border: active ? `1px solid ${color || "#38bdf8"}` : UI.border,
								background: active ? "rgba(56,189,248,0.16)" : "transparent",
								color: active ? (color || "inherit") : UI.muted,
							},
						},
						label,
					);
				}

				function ActionButton({ label, busy, danger, onClick }) {
					return h(
						"button",
						{
							type: "button",
							disabled: busy,
							onClick,
							style: {
								padding: "6px 11px",
								borderRadius: "7px",
								fontSize: "12px",
								fontWeight: 500,
								cursor: busy ? "wait" : "pointer",
								border: danger ? "1px solid rgba(239,68,68,0.45)" : UI.border,
								background: danger ? "rgba(239,68,68,0.12)" : "var(--dsw-bg-tertiary, rgba(148,163,184,0.14))",
								color: danger ? "#f87171" : "inherit",
								opacity: busy ? 0.6 : 1,
							},
						},
						busy ? `${label}…` : label,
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

					return h(
						"div",
						{ style: { display: "flex", flexDirection: "column", height: "100%", fontSize: "12px", overflow: "hidden" } },
						h(
							"div",
							{ style: { padding: "10px 12px", borderBottom: UI.border, display: "flex", flexDirection: "column", gap: "8px" } },
							h(
								"div",
								{ style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" } },
								h(
									"div",
									{ style: { display: "flex", alignItems: "center", gap: "6px", fontWeight: 600 } },
									h("span", { style: { width: "7px", height: "7px", borderRadius: "50%", background: connected ? "#22c55e" : "#ef4444" } }),
									`Event Stream (${filtered.length}/${events.length})`,
								),
								h(
									"div",
									{ style: { display: "flex", gap: "6px" } },
									h(Pill, { label: paused ? "Resume" : "Pause", active: paused, color: "#f59e0b", onClick: () => setPaused((v) => !v) }),
									h(Pill, { label: "Clear", active: false, onClick: clearAll }),
								),
							),
							h("input", {
								type: "text",
								value: query,
								onChange: (e) => setQuery(e.target.value),
								placeholder: "Filter by event, summary, sessionId, payload…",
								style: {
									width: "100%",
									boxSizing: "border-box",
									padding: "5px 8px",
									borderRadius: "6px",
									border: UI.border,
									background: "transparent",
									color: "inherit",
									fontSize: "11px",
								},
							}),
							h(
								"div",
								{ style: { display: "flex", flexWrap: "wrap", gap: "4px" } },
								["all", "host", "gateway", "client"].map((s) =>
									h(Pill, { key: s, label: s, active: sourceFilter === s, color: SOURCE_COLORS[s], onClick: () => setSourceFilter(s) }),
								),
							),
							h(
								"div",
								{ style: { display: "flex", flexWrap: "wrap", gap: "4px" } },
								["all", "head", "memory", "routine", "worker", "goal", "approval", "gateway", "pet"].map((d) =>
									h(Pill, { key: d, label: d, active: domainFilter === d, onClick: () => setDomainFilter(d) }),
								),
							),
						),
						h(
							"div",
							{ style: { flex: 1, overflowY: "auto", padding: "8px 10px", display: "flex", flexDirection: "column", gap: "6px" } },
							filtered.length === 0
								? h("div", { style: { color: UI.muted, padding: "24px 8px", textAlign: "center" } }, "No events matching filter yet.")
								: filtered.map((ev) => {
										const isOpen = expandedSeq === ev.seq;
										const time = String(ev.at || "").slice(11, 23);
										return h(
											"div",
											{
												key: ev.seq,
												onClick: () => setExpandedSeq(isOpen ? null : ev.seq),
												style: {
													padding: "7px 9px",
													borderRadius: "7px",
													border: UI.border,
													background: UI.cardBg,
													cursor: "pointer",
												},
											},
											h(
												"div",
												{ style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", marginBottom: "3px" } },
												h("span", { style: { fontFamily: UI.mono, fontSize: "10px", color: UI.muted } }, time),
												h(
													"span",
													{
														style: {
															fontSize: "10px",
															fontWeight: 600,
															padding: "1px 5px",
															borderRadius: "4px",
															color: SOURCE_COLORS[ev.source] || "#cbd5e1",
															background: "rgba(148,163,184,0.12)",
														},
													},
													ev.source,
												),
												h(
													"span",
													{ style: { fontFamily: UI.mono, fontSize: "11px", fontWeight: 600, color: LEVEL_COLORS[ev.level] || "inherit" } },
													`${ev.domain}:${ev.event}`,
												),
											),
											h("div", { style: { fontSize: "11px", lineHeight: 1.4, wordBreak: "break-word" } }, ev.summary || "(no summary)"),
											isOpen && ev.data !== undefined
												? h(
														"pre",
														{
															style: {
																marginTop: "6px",
																padding: "6px 8px",
																borderRadius: "6px",
																background: "rgba(0,0,0,0.28)",
																fontFamily: UI.mono,
																fontSize: "10px",
																overflowX: "auto",
																whiteSpace: "pre-wrap",
																wordBreak: "break-all",
															},
														},
														JSON.stringify(ev.data, null, 2),
													)
												: null,
										);
									}),
						),
					);
				}

				function WhaleRuntimePage() {
					const [tab, setTab] = useState("memory");
					const [state, setState] = useState(null);
					const [loading, setLoading] = useState(true);
					const [busyAction, setBusyAction] = useState("");
					const [lastResult, setLastResult] = useState(null);
					const [selectedNote, setSelectedNote] = useState(0);
					const [goalTitle, setGoalTitle] = useState("Debug Sandbox Goal");
					const [goalPath, setGoalPath] = useState("/tmp");

					const refresh = async () => {
						setLoading(true);
						const res = await debugFetch("/whale-debug/state");
						if (res.ok && res.data?.ok) setState(res.data);
						setLoading(false);
					};

					useEffect(() => {
						void refresh();
						const id = setInterval(() => void refresh(), 5000);
						return () => clearInterval(id);
					}, []);

					const runAction = async (action, params = {}) => {
						setBusyAction(action);
						const res = await debugFetch("/whale-debug/action", { action, params });
						setLastResult({ action, at: new Date().toISOString(), ...res });
						setBusyAction("");
						await refresh();
					};

					const tabs = [
						{ id: "memory", label: "Memory" },
						{ id: "head", label: "HEAD & Routines" },
						{ id: "goals", label: "Goals & Sandbox" },
						{ id: "gateway", label: "Gateway & Surfaces" },
					];

					const sectionCard = (title, children, controlBar = null) =>
						h(
							"div",
							{ style: { border: UI.border, borderRadius: "10px", background: UI.cardBg, padding: "14px 16px", display: "flex", flexDirection: "column", gap: "10px" } },
							h(
								"div",
								{ style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" } },
								h("div", { style: { fontWeight: 600, fontSize: "13px" } }, title),
								controlBar,
							),
							children,
						);

					const renderMemory = () => {
						const m = state?.memory || {};
						const hot = m.hot || {};
						const notes = Array.isArray(m.notes) ? m.notes : [];
						const topics = Array.isArray(m.topics) ? m.topics : [];
						const runs = Array.isArray(m.runs) ? m.runs : [];
						return h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: "14px" } },
							sectionCard(
								`MEMORY.md Hot Cache (${hot.lines ?? 0} / 300 lines)`,
								h("pre", { style: { margin: 0, maxHeight: "260px", overflow: "auto", fontFamily: UI.mono, fontSize: "11px", whiteSpace: "pre-wrap" } }, hot.content || "(empty)"),
								h(
									"div",
									{ style: { display: "flex", gap: "8px" } },
									h(ActionButton, { label: "Run memory:capture", busy: busyAction === "routine.run", onClick: () => runAction("routine.run", { key: "memory:capture" }) }),
									h(ActionButton, { label: "Run memory:semantic", busy: busyAction === "routine.run", onClick: () => runAction("routine.run", { key: "memory:semantic" }) }),
								),
							),
							sectionCard(
								`Daily Notes (${notes.length}) & Topics (${topics.length})`,
								h(
									"div",
									{ style: { display: "grid", gridTemplateColumns: "220px 1fr", gap: "12px" } },
									h(
										"div",
										{ style: { display: "flex", flexDirection: "column", gap: "4px" } },
										notes.length === 0
											? h("div", { style: { color: UI.muted, fontSize: "12px" } }, "No daily notes yet.")
											: notes.map((n, idx) =>
													h(Pill, { key: n.name, label: n.name, active: selectedNote === idx, onClick: () => setSelectedNote(idx) }),
												),
										topics.length > 0 ? h("div", { style: { marginTop: "8px", fontSize: "11px", color: UI.muted } }, `Topics: ${topics.map((t) => t.slug).join(", ")}`) : null,
									),
									h(
										"pre",
										{ style: { margin: 0, maxHeight: "220px", overflow: "auto", fontFamily: UI.mono, fontSize: "11px", whiteSpace: "pre-wrap" } },
										notes[selectedNote]?.content || "(select a note)",
									),
								),
							),
							sectionCard(
								`Memory Routine Ledger (${runs.length})`,
								runs.length === 0
									? h("div", { style: { color: UI.muted, fontSize: "12px" } }, "No memory routine runs recorded in this process yet.")
									: h("pre", { style: { margin: 0, maxHeight: "180px", overflow: "auto", fontFamily: UI.mono, fontSize: "11px" } }, JSON.stringify(runs.slice(0, 10), null, 2)),
							),
						);
					};

					const renderHead = () => {
						const hd = state?.head || {};
						const snap = hd.snapshot || {};
						const policy = hd.policy || {};
						const keys = Array.isArray(hd.routineKeys) ? hd.routineKeys : [];
						return h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: "14px" } },
							sectionCard(
								"HEAD Session & Rotation Parameters",
								h("pre", { style: { margin: 0, fontFamily: UI.mono, fontSize: "11px", whiteSpace: "pre-wrap" } }, JSON.stringify({ currentSessionId: snap.currentSessionId, policy, chain: snap.chain || [] }, null, 2)),
								h(ActionButton, { label: "Rotate HEAD Now", busy: busyAction === "head.rotate", onClick: () => runAction("head.rotate", { reason: "debug_manual" }) }),
							),
							sectionCard(
								`Registered Background Routines (${keys.length})`,
								h("pre", { style: { margin: 0, maxHeight: "220px", overflow: "auto", fontFamily: UI.mono, fontSize: "11px" } }, JSON.stringify(hd.routineRuns || [], null, 2)),
								h(
									"div",
									{ style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
									keys.map((k) =>
										h(ActionButton, { key: k, label: `Trigger ${k}`, busy: busyAction === "routine.run", onClick: () => runAction("routine.run", { key: k }) }),
									),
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
							{ style: { display: "flex", flexDirection: "column", gap: "14px" } },
							sectionCard(
								`Sandbox Writable Roots Granted to Current HEAD (${granted.length})`,
								h("pre", { style: { margin: 0, fontFamily: UI.mono, fontSize: "11px" } }, granted.length ? granted.join("\n") : "(no Goal.paths granted yet)"),
								h(
									"div",
									{ style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } },
									h("input", {
										value: goalTitle,
										onChange: (e) => setGoalTitle(e.target.value),
										placeholder: "Goal title",
										style: { padding: "5px 8px", borderRadius: "6px", border: UI.border, background: "transparent", color: "inherit", fontSize: "12px", width: "160px" },
									}),
									h("input", {
										value: goalPath,
										onChange: (e) => setGoalPath(e.target.value),
										placeholder: "Absolute path",
										style: { padding: "5px 8px", borderRadius: "6px", border: UI.border, background: "transparent", color: "inherit", fontSize: "12px", width: "180px" },
									}),
									h(ActionButton, { label: "Create Goal + Grant Path", busy: busyAction === "goal.create", onClick: () => runAction("goal.create", { title: goalTitle, paths: goalPath ? [goalPath] : [] }) }),
								),
							),
							sectionCard(
								`Active Goals (${active.length})`,
								active.length === 0
									? h("div", { style: { color: UI.muted, fontSize: "12px" } }, "No active goals.")
									: h(
											"div",
											{ style: { display: "flex", flexDirection: "column", gap: "8px" } },
											active.map((goal) =>
												h(
													"div",
													{ key: goal.goal_id, style: { padding: "8px 10px", borderRadius: "7px", border: UI.border, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" } },
													h(
														"div",
														null,
														h("div", { style: { fontWeight: 600, fontSize: "12px" } }, `${goal.title} (${goal.goal_id})`),
														h("div", { style: { fontSize: "11px", color: UI.muted, fontFamily: UI.mono } }, `paths=${JSON.stringify(goal.paths || [])} schedules=${JSON.stringify(goal.scheduleIds || [])}`),
													),
													h(ActionButton, { label: "Mark Done", danger: true, busy: busyAction === "goal.done", onClick: () => runAction("goal.done", { goal_id: goal.goal_id }) }),
												),
											),
										),
							),
						);
					};

					const renderGateway = () => {
						const gw = state?.gateway || {};
						return h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: "14px" } },
							sectionCard(
								`Gateway & Surfaces (${gw.connected ? "Connected" : "Offline"})`,
								h("pre", { style: { margin: 0, maxHeight: "260px", overflow: "auto", fontFamily: UI.mono, fontSize: "11px" } }, JSON.stringify({ status: gw.status, presence: gw.presence, pendingApprovals: gw.pendingApprovals }, null, 2)),
								h(
									"div",
									{ style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
									h(ActionButton, { label: "Send Test Approval Card", busy: busyAction === "approval.test", onClick: () => runAction("approval.test", {}) }),
									h(ActionButton, { label: "Pet Cue: happy", busy: busyAction === "pet.cue", onClick: () => runAction("pet.cue", { mood: "happy" }) }),
									h(ActionButton, { label: "Pet Cue: peek", busy: busyAction === "pet.cue", onClick: () => runAction("pet.cue", { mood: "peek" }) }),
									h(ActionButton, { label: "Simulate Pet Poke", busy: busyAction === "pet.interact", onClick: () => runAction("pet.interact", { kind: "pet", zone: "head" }) }),
								),
							),
						);
					};

					return h(
						"div",
						{ style: { height: "100%", overflowY: "auto", padding: "20px 24px", display: "flex", flexDirection: "column", gap: "16px", boxSizing: "border-box" } },
						h(
							"div",
							{ style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" } },
							h(
								"div",
								{ style: { display: "flex", alignItems: "center", gap: "8px" } },
								h(WhaleGlyph, { size: 20 }),
								h("span", { style: { fontSize: "17px", fontWeight: 700 } }, "Whale Runtime"),
								h("span", { style: { fontSize: "12px", color: UI.muted } }, loading ? "Refreshing…" : `Updated ${String(state?.at || "").slice(11, 19)}`),
							),
							h(ActionButton, { label: "Refresh", busy: loading, onClick: refresh }),
						),
						h(
							"div",
							{ style: { display: "flex", gap: "8px", flexWrap: "wrap", borderBottom: UI.border, paddingBottom: "10px" } },
							tabs.map((t) =>
								h(Pill, { key: t.id, label: t.label, active: tab === t.id, onClick: () => setTab(t.id) }),
							),
						),
						tab === "memory" ? renderMemory() : tab === "head" ? renderHead() : tab === "goals" ? renderGoals() : renderGateway(),
						lastResult
							? sectionCard(
									`Last Control Action: ${lastResult.action} (${lastResult.ok ? "OK" : "FAILED"})`,
									h("pre", { style: { margin: 0, maxHeight: "180px", overflow: "auto", fontFamily: UI.mono, fontSize: "11px" } }, JSON.stringify(lastResult.data, null, 2)),
								)
							: null,
					);
				}

				// Slot 1: Left Sidebar Global Entry -> Whale Runtime (4 functional domains, Data + Control planes).
				ctx.inject(["slots"], (scoped) => {
					const PANEL_ID = "whale-runtime";
					const d1 = scoped.slots.inject("sidebar.panellist", () =>
						scoped.slots.register(
							{ name: "sidebar.panellist", id: PANEL_ID, order: 20, label: () => "Whale Runtime" },
							() => h(WhaleGlyph, { size: 15 }),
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

				// Slot 2: Right Sidebar Dock Tab -> Whale Event Stream (unified Host + Gateway + Client visual debugger).
				ctx.inject(["slots", "sidebarRightTabs"], (scoped) => {
					const TAB_ID = "whale-events";
					const dType = scoped.sidebarRightTabs.register({
						id: TAB_ID,
						kind: TAB_ID,
						multiple: false,
						priority: "builtin",
						title: () => "Whale Events",
						guide: [
							{
								id: "open",
								order: 30,
								title: () => "Whale Event Stream",
								description: () => "Live Host, Gateway & Pet event debugger",
								icon: () => h(WhaleGlyph, { size: 18 }),
							},
						],
					});
					const dPane = scoped.slots.inject("sidebar.right.pane.tab", () =>
						scoped.slots.register({ name: "sidebar.right.pane.tab", key: TAB_ID }, EventStreamPanel),
					);
					const dTitle = scoped.slots.inject("sidebar.right.pane.tab.title", () =>
						scoped.slots.register({ name: "sidebar.right.pane.tab.title", key: TAB_ID }, () => h("span", null, "🐋 Events")),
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
