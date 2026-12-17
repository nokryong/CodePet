(function attachAgentRoom(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatAgentRoom = api;
})(globalThis, () => {
  const characters = ["claude", "codex", "agy"];
  const names = ["클", "짚", "젬"];
  const greetings = ["왔어요?", "주인님!", "여기예요!"];
  let roomPaused = false;

  function firstLine(text) {
    const line = String(text || "").slice(0, 2048)
      .split(/\r?\n/u).map(part => part.split("[[CODEPET_")[0].trim()).find(Boolean) || "";
    const clean = line.replace(/^[-#>*\s]+/u, "").replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
      .replace(/[*\x60~]/gu, "").replace(/\s+/gu, " ").trim();
    const chars = Array.from(clean);
    return chars.length > 40 ? chars.slice(0, 39).join("") + "…" : clean;
  }

  // Never copy command lines, tool arguments or diagnostics into the room.
  function stepLabel(step) {
    switch (step.type) {
      case "read": return "파일 확인 중";
      case "edit": case "write": case "delete": return "파일 수정 중";
      case "search": return "자료 확인 중";
      case "web": return "웹 검색 중";
      case "think": return "생각 중";
      case "plan": return "계획 중";
      case "agent": return "협업 중";
      case "command":
        if (/\b(?:test|pytest|vitest|jest|mocha|playwright)\b/iu.test(step.target)) return "테스트 중";
        if (/\bbuild\b/iu.test(step.target)) return "빌드 중";
        return "명령 실행 중";
      default: return "작업 중";
    }
  }

  // Only current activity is retained when the panel is closed. Speech belongs to
  // a single thread and is never reconstructed from history or streaming deltas.
  function createState({ characterFor, text, now = () => performance.now() }) {
    let busy = new Set();
    let exhausted = new Set();
    const runs = new Map();
    const speech = new Map();
    let refresh = null;

    function say(id, line, duration, extra = {}) {
      if (!refresh || !characters.includes(id)) return;
      const start = now();
      speech.set(id, { line, start, end: start + duration, ...extra });
      refresh();
    }

    function sync(ids) {
      busy = new Set(ids);
      for (const [agentId] of runs) if (!busy.has(agentId)) runs.delete(agentId);
      refresh?.();
    }

    function run(event) {
      const { kind, agentId, runId, step, calledBy } = event;
      const id = characterFor(agentId);
      if (!characters.includes(id)) return;
      if (kind === "run-start") {
        runs.set(agentId, { runId, steps: new Map() });
        speech.delete(id);
        if (calledBy) {
          const from = characterFor(calledBy);
          const visit = characters.indexOf(id);
          if (from !== id && characters.includes(from)) return say(from, text(names[visit]) + "!", 3600, { visit });
        }
      } else {
        const current = runs.get(agentId);
        if (current && current.runId !== runId) return;
        if (kind === "run-end") {
          runs.delete(agentId);
          if (speech.get(id)?.commentary) speech.delete(id);
        } else if (kind === "status" && current) {
          const safe = ["생각 중", "검토 중", "파일 확인 중", "테스트 중", "웹 검색 중"];
          current.label = safe.find(label => event.label === text(label));
        } else if (kind === "step" && step?.id && (current || busy.has(agentId))) {
          const steps = current?.steps || new Map();
          if (!current) runs.set(agentId, { runId, steps });
          else current.label = null;
          if (step.status === "running") steps.set(step.id, stepLabel(step));
          else steps.delete(step.id);
        } else return;
      }
      refresh?.();
    }

    function message(entry) {
      if (!refresh || entry.authorType !== "agent") return;
      const id = characterFor(entry.author, entry.agentMeta?.providerId);
      const commentary = entry.phase === "commentary";
      const line = entry.error ? text("작업 실패") : firstLine(entry.text);
      if (!line && commentary) return;
      say(id, line || text("새 답변"), commentary ? 3500 : 6000, { wave: !entry.error && !commentary, commentary });
    }

    function snapshot() {
      const time = now();
      return characters.map(id => {
        const note = speech.get(id);
        if (note && note.end <= time) speech.delete(id);
        const active = speech.get(id);
        const elapsed = active ? (time - active.start) / 1000 : 0;
        const workers = [...busy].filter(agentId => characterFor(agentId) === id);
        const label = workers.map(agentId => runs.get(agentId)).filter(Boolean)
          .map(run => [...run.steps.values()].at(-1) || run.label).find(Boolean);
        const working = workers.length > 0;
        const asleep = !working && exhausted.has(id);
        const status = working ? text(label || "작업 중") : asleep ? text("한도 소진") : "";
        return {
          id, busy: working, exhausted: asleep, status, elapsed,
          line: active?.line || (working ? status : ""),
          wave: Boolean(active?.wave && elapsed < 1.65), visit: active?.visit,
          remaining: active ? active.end - time : 0,
        };
      });
    }

    return {
      sync, run, message, snapshot,
      usage(rows) {
        exhausted = new Set(rows.filter(row => !row.stale && row.remaining === 0).map(row => row.id));
        refresh?.();
      },
      greet(index) { say(characters[index], text(greetings[index]), 2200, { wave: true }); },
      reset() { speech.clear(); runs.clear(); sync([]); },
      listen(handler) {
        refresh = handler;
        return () => { refresh = null; speech.clear(); };
      },
    };
  }

  function mount(panel, model, { text, mention, mentionFor }) {
    const root = document.createElement("div");
    root.id = "agent-room";
    const stage = document.createElement("div");
    stage.className = "room-stage";
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 1200;
    canvas.setAttribute("role", "button");
    canvas.setAttribute("aria-label", text("다 같이 인사하기"));
    canvas.tabIndex = 0;
    stage.append(canvas);
    const controls = document.createElement("div");
    controls.className = "room-controls";
    const friends = characters.map((id, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.character = id;
      const name = document.createElement("strong");
      const status = document.createElement("span");
      button.append(name, status);
      button.addEventListener("click", () => {
        const alias = mentionFor(id);
        if (alias) mention(alias);
      });
      controls.append(button);
      const bubble = document.createElement("div");
      bubble.className = "room-speech";
      bubble.dataset.character = id;
      bubble.hidden = true;
      const line = document.createElement("span");
      bubble.append(line);
      stage.append(bubble);
      return { button, name, status, bubble, line, fallback: text(names[index]) };
    });
    const footer = document.createElement("div");
    footer.className = "room-footer";
    const hint = document.createElement("span");
    hint.textContent = text("달을 누르면 다 같이 인사해요");
    const pause = document.createElement("button");
    pause.type = "button";
    footer.append(hint, pause);
    root.append(stage, controls, footer);
    panel.replaceChildren(root);

    let scene, frame, timer, disposed = false;
    // The dance is the content of the room. Windows VMs can report reduced
    // motion even when the user has not paused playback in CodePet.
    let paused = roomPaused || document.documentElement.dataset.reducedMotion === "on";
    let time = 0, prev = 0;
    const poses = { idle: "쉬는 중", sleep: "낮잠 중", walk: "산책 중", dance: "춤추는 중", wave: "인사", visit: "협업 중" };
    function paint(now) {
      if (!scene || disposed || document.hidden) return;
      const states = model.snapshot();
      const positions = scene.draw(time, states);
      for (const [i, state] of states.entries()) {
        const { button, status, bubble, line } = friends[i];
        const { action, x, y } = positions[i];
        const label = state.status || text(poses[action] || "작업 중");
        if (status.textContent !== label) status.textContent = label;
        if (button.dataset.pose !== action) button.dataset.pose = action;
        if (line.textContent !== state.line) line.textContent = state.line;
        if (bubble.hidden === Boolean(state.line)) bubble.hidden = !state.line;
        if (state.line) {
          const center = Math.max(24, Math.min(76, x / 4));
          if (friends[i].x !== center || friends[i].y !== y) {
            friends[i].x = center;
            friends[i].y = y;
            bubble.style.left = center + "%";
            bubble.style.top = Math.max(16, y / 6) + "%";
          }
        }
      }
      if (paused) {
        const delay = Math.min(...states.filter(s => s.remaining).map(s =>
          s.wave ? Math.min(s.remaining, 1650 - s.elapsed * 1000) : s.remaining));
        if (Number.isFinite(delay)) timer = setTimeout(refresh, Math.ceil(delay) + 1);
      }
      prev = now;
    }
    function tick(now) {
      frame = null;
      if (disposed || paused || document.hidden) return;
      if (now - prev >= 1000 / 24 - 1) {
        time += Math.min((now - prev) / 1000, .1);
        paint(now);
      }
      frame = requestAnimationFrame(tick);
    }
    function refresh() {
      clearTimeout(timer);
      if (disposed) return;
      for (const [i, friend] of friends.entries()) {
        const alias = mentionFor(characters[i]);
        const name = alias ? "@" + alias : friend.fallback;
        if (name === friend.name.textContent) continue;
        friend.name.textContent = name;
        friend.button.disabled = !alias;
        friend.button.title = alias ? text`@${alias} 멘션` : text("이 스레드에서 비활성화됨");
      }
      const pauseLabel = text(paused ? "움직임 재생" : "움직임 멈춤");
      if (pause.textContent !== pauseLabel) pause.textContent = pauseLabel;
      // In motion, the next frame picks up all events in a burst together.
      if (paused || document.hidden) {
        cancelAnimationFrame(frame);
        frame = null;
      }
      if (scene && !document.hidden && frame == null) {
        paint(performance.now());
        if (!paused) frame = requestAnimationFrame(tick);
      }
    }
    function greetAll() { friends.forEach((_, i) => model.greet(i)); }
    canvas.onclick = event => {
      if (!scene) return;
      const rect = canvas.getBoundingClientRect();
      const hits = scene.hit((event.clientX - rect.left) * 400 / rect.width, (event.clientY - rect.top) * 600 / rect.height);
      for (const i of hits) model.greet(i);
    };
    canvas.onkeydown = event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); greetAll(); }
    };
    pause.onclick = () => { roomPaused = paused = !paused; refresh(); };
    const unsubscribe = model.listen(refresh);
    document.addEventListener("visibilitychange", refresh);
    refresh();
    globalThis.chatAgentRoomScene.create(canvas).then(loaded => {
      if (disposed) return;
      scene = loaded;
      refresh();
    }).catch(() => {
      if (disposed) return;
      hint.textContent = text("방 그림을 열 수 없어요");
      pause.hidden = true;
    });
    return {
      dispose() {
        disposed = true;
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        unsubscribe();
        document.removeEventListener("visibilitychange", refresh);
        root.remove();
      },
    };
  }
  return { createState, mount, firstLine, stepLabel };
});
