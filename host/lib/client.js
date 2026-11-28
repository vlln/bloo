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
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
