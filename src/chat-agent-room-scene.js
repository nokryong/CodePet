(function attachAgentRoomScene(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.chatAgentRoomScene = api;
})(globalThis, () => {
  // Source rectangles in the original trio v3 atlases, before scaling to 400 x 600.
  const assets = [
    "attic",
    "props",
    "furniture",
    "claude-walk",
    "claude-sit",
    "zip-west",
    "zip-sit",
    "gem-walk",
    "gem-sit",
    "zip-east",
  ];
  // Each dance is a sheet of 200px cells, eight per row. Dance 2 keeps
  // the GIF's longer holds as repeated 80ms cells. Ground lines are measured
  // once per sheet so footwork and jumps within a routine stay intact.
  const dances = [
    { name: "dance2", count: 35, ms: 80, ground: [183, 184, 184] },
    { name: "dance3", count: 34, ms: 100, ground: [189, 190, 189] },
    { name: "amiya", count: 71, ms: 100, ground: [186, 182, 174] },
  ];
  const characters = ["claude", "zip", "gem"];
  const danceAssets = characters.flatMap(name => dances.map(d => name + "-" + d.name));
  const frames = {
    "claude-walk": [
      [50, 30, 359, 383],
      [501, 30, 350, 379],
      [946, 30, 348, 383],
      [1393, 30, 344, 377],
      [51, 474, 356, 384],
      [504, 474, 346, 380],
      [945, 474, 349, 382],
      [1390, 474, 348, 380],
    ],
    "claude-sit": [
      [23, 42, 374, 351],
      [440, 42, 374, 350],
      [858, 41, 374, 351],
      [23, 460, 374, 351],
      [440, 460, 379, 351],
      [858, 460, 379, 351],
      [23, 878, 374, 351],
      [437, 886, 378, 343],
      [850, 908, 383, 325],
    ],
    "zip-west": [
      [127, 35, 453, 549],
      [685, 35, 456, 550],
      [126, 659, 457, 552],
      [687, 659, 455, 554],
    ],
    "zip-east": [
      [147, 57, 415, 544],
      [704, 60, 418, 540],
      [138, 654, 428, 543],
      [706, 656, 422, 542],
    ],
    "zip-sit": [
      [21, 19, 380, 379],
      [430, 19, 382, 380],
      [843, 19, 382, 379],
      [20, 436, 384, 382],
      [429, 437, 389, 380],
      [841, 435, 390, 383],
      [19, 855, 384, 381],
      [428, 866, 391, 370],
      [841, 886, 399, 347],
    ],
    "gem-walk": [
      [39, 26, 374, 381],
      [486, 25, 368, 383],
      [927, 26, 370, 381],
      [1365, 27, 376, 380],
      [32, 476, 378, 374],
      [481, 476, 372, 378],
      [925, 477, 372, 378],
      [1366, 479, 378, 374],
    ],
    "gem-sit": [
      [6, 39, 408, 346],
      [424, 39, 407, 346],
      [842, 39, 408, 346],
      [6, 457, 408, 346],
      [424, 457, 407, 346],
      [842, 457, 408, 346],
      [6, 875, 408, 346],
      [424, 876, 412, 345],
      [836, 886, 416, 335],
    ],
  };

  async function loadImage(name) {
    const image = new Image();
    image.src = "./agent-room-assets/" + name + ".webp";
    await image.decode();
    return image;
  }

  async function create(canvas, { random = Math.random, load = loadImage } = {}) {
    const bg = await load("attic");
    const ctx = canvas.getContext("2d", { alpha: false });
    const { sin, cos, PI, pow, abs, min, max, floor } = Math;
    const clamp = (v, a = 0, b = 1) => max(a, min(b, v)),
      smooth = (v) => {
        v = clamp(v);
        return v * v * (3 - 2 * v);
      };
    function ellipse(x, y, rx, ry, fill) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, 2 * PI);
      ctx.fill();
    }
    function twinkle(x, y, r, a) {
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = a;
      ctx.fillStyle = "#ffffe6";
      ctx.beginPath();
      ctx.moveTo(0, -r);
      for (let i = 0; i < 4; i++) {
        ctx.quadraticCurveTo(0, 0, r, 0);
        ctx.rotate(PI / 2);
      }
      ctx.fill();
      ctx.restore();
    }
    function atmosphere(t) {
      ctx.drawImage(bg, 0, 0, 400, 600);
      for (const [x, y, r] of starlight) {
        const a = pow((sin(t * 2.65 + x * 0.87) + 1) / 2, 3);
        twinkle(x, y, r * (0.42 + 0.75 * a), 0.28 + a * 0.72);
      }
    }
    function rounded(x, y, w, h, r, fill, stroke, line = 1.2) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = line;
        ctx.stroke();
      }
    }
    function drawText(s, x, y, size, color, outline = 0) {
      ctx.save();
      ctx.font = "bold " + size + 'px "Malgun Gothic",sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      if (outline) {
        ctx.lineWidth = outline;
        ctx.strokeStyle = "#4b4163";
        ctx.strokeText(s, x, y);
      }
      ctx.fillStyle = color;
      ctx.fillText(s, x, y);
      ctx.restore();
    }

    const starlight = [
      [164, 87.7, 5],
      [177.4, 79, 6],
      [233.9, 90, 4.3],
      [222, 110, 2],
      [158, 123, 3],
    ];
    // Play whole loops on a single clock. Messages, greetings and activity
    // update the overlays only, so they can never reset a dancer's frame.
    const clips = (await Promise.all(dances.map(async dance => {
      try {
        const sheets = await Promise.all(characters.map(name => load(name + "-" + dance.name)));
        return { ...dance, sheets };
      } catch {
        return null;
      }
    }))).filter(Boolean);
    if (clips.length) {
      const places = [
        { x: 101, bottom: 356, size: 192 },
        { x: 200, bottom: 553, size: 212 },
        { x: 299, bottom: 356, size: 192 },
      ];
      const positions = places.map(({ x, bottom, size }) => ({ action: "dance", x, y: bottom - size }));
      let clip = clips[floor(random() * clips.length)];
      let start = 0;
      function draw(t) {
        const now = Math.round(t * 1000);
        while (now - start >= clip.count * clip.ms) {
          start += clip.count * clip.ms;
          clip = clips[floor(random() * clips.length)];
        }
        const frame = clamp(floor((now - start) / clip.ms), 0, clip.count - 1);
        ctx.setTransform(2, 0, 0, 2, 0, 0);
        ctx.imageSmoothingQuality = "high";
        atmosphere(t);
        for (const [i, { x, bottom, size }] of places.entries()) {
          const floorY = bottom - size * 0.06;
          shadow(x, floorY, size * 0.245, size * 0.037, 0.16);
          ctx.drawImage(clip.sheets[i], (frame % 8) * 200, floor(frame / 8) * 200, 200, 200,
            x - size / 2, floorY - size * clip.ground[i] / 200, size, size);
        }
        return positions;
      }
      function hit(x, y) {
        if (x >= 145 && x < 254 && y <= 121 && y >= 37) return [0, 1, 2];
        const i = places.findIndex(p => abs(x - p.x) <= p.size / 2 && y >= p.bottom - p.size && y <= p.bottom);
        return i < 0 ? [] : [i];
      }
      return { draw, hit };
    }

    // Fall back to the original room if no complete trio could be loaded.
    const images = [bg, ...await Promise.all(assets.slice(1).map(load))];
    const [, desk, furn] = images;
    const people = [
      {
        x: 95,
        y: 289,
        side: -1,
        deskW: 177,
        top: 143,
        offset: 0,
        table: [53, 67, 1150, 378],
        pc: [109, 927, 464, 270],
        seated: null,
        steps: null,
      },
      {
        x: 200,
        y: 466,
        side: 0,
        deskW: 220,
        top: 148,
        offset: 16,
        table: [44, 156, 1166, 443],
        pc: [664, 774, 486, 301],
        seated: null,
        steps: null,
      },
      {
        x: 305,
        y: 289,
        side: 1,
        deskW: 177,
        top: 176,
        offset: 8,
        table: [53, 456, 1150, 411],
        pc: [671, 926, 461, 272],
        seated: null,
        steps: null,
      },
    ];
    const taps = [
      0, 1, 0, 2, 1, 2, 0, 1, 0, 2, 0, 1, 0, 0, 2, 1, 0, 2, 0, 1, 2, 1, 0, 2, 0, 3, 0, 0, 0, 1, 2, 0, 2, 0,
    ];
    const cycle = 24;
    function path(points) {
      const ds = [0];
      points.slice(1).forEach(([x, y], i) => ds.push(ds[i] + Math.hypot(x - points[i][0], y - points[i][1])));
      return function (progress) {
        const d = ds.at(-1) * clamp(progress);
        let i = 1;
        while (i < ds.length - 1 && ds[i] < d) i++;
        const [x, y] = points[i - 1],
          [ex, ey] = points[i],
          r = (d - ds[i - 1]) / (ds[i] - ds[i - 1]);
        return { x: x + (ex - x) * r, y: y + (ey - y) * r, right: ex > x, d };
      };
    }

    for (const [i, p] of people.entries()) {
      const key = characters[i];
      p.seated = frames[key + "-sit"];
      p.steps = i === 1 ? [...frames["zip-west"], ...frames["zip-east"]] : frames[key + "-walk"];
      p.scale = [112, 118, 111][i] / p.seated[0][3];
      p.legScale = [0, 4].map((j) => 1 / Math.max(...p.steps.slice(j, j + 4).map((f) => f[3])));
      p.id = i;
      p.walk = images[3 + 2 * i];
      p.face = images[4 + 2 * i];
      if (i === 1) p.east = images[9];
      const half = [
        [95, 319],
        [144, 317],
        [191, 322],
        [198, 336],
        [183, 349],
        [122, 360],
        [80, 375],
        [75, 397],
        [79, 417],
        [85, 440],
        [77, 472],
      ];
      const outer = [...half, ...half.slice(0, -1).reverse()].map(([x, y]) => [p.side === 1 ? 400 - x : x, y]);
      const front = [
        [200, 491],
        [111, 499],
        [68, 507],
        [66, 534],
        [80, 550],
        [173, 558],
        [262, 560],
        [328, 552],
        [333, 536],
        [331, 511],
        [290, 500],
        [200, 491],
      ];
      p.route = path(p.side ? outer : front);
    }

    // A visit starts at the caller's chair and follows the aisle to the other desk.
    function visit(p, to) {
      const side = to === 0 ? 76 : 324;
      const points =
        p.id === 1
          ? [
              [200, 491],
              [side, 478],
              [side, 370],
                [200, 360],
                [to === 0 ? 190 : 210, 339],
            ]
          : to === 1
            ? [
                [p.x, 319],
                [p.x, 352],
                [p.side === 1 ? 324 : 76, 465],
              ]
            : [
                [p.x, 319],
                [200, 322],
                [to === 0 ? 190 : 210, 339],
              ];
      return path(points);
    }
    function poseAt(p, t, state) {
      const phase = (t + cycle - p.offset) % cycle;
      const elapsed = state.elapsed;
      if (state.visit !== undefined) {
        if (p.visitTo !== state.visit) {
          p.visitTo = state.visit;
          p.visitRoute = visit(p, state.visit);
        }
        const progress = clamp(min(elapsed, 3.6 - elapsed) / 1.35);
        const at = p.visitRoute(progress);
        if (elapsed > 2.25) at.right = !at.right;
        return { action: "visit", at, slide: 0 };
      }
      if (state.wave) return { action: "wave", dt: elapsed, slide: 0 };
      if (state.busy) return { action: "code", dt: t, slide: 0 };
      if (state.exhausted) return { action: "sleep", dt: t + 2, slide: 1 };
      if (state.line) return { action: "idle", slide: 0 };
      if (phase >= 2 && phase < 8) return { action: "walk", at: p.route((phase - 2) / 6), slide: 0 };
      if (phase >= 12 && phase < 15.8) {
        const dt = phase - 12;
        return { action: "sleep", dt, slide: smooth(dt / 0.28) * smooth((15.8 - phase) / 0.3) };
      }
      return { action: "idle", slide: 0 };
    }
    function shadow(x, y, rx, ry, opacity = 0.13) {
      ellipse(x, y, rx, ry, "rgba(78,48,77," + opacity + ")");
    }
    function sprite(img, frame, cx, bottom, scale, margin = 4) {
      const [sx, sy, sw, sh] = frame,
        w = sw * scale,
        h = sh * scale,
        m = margin * scale;
      ctx.drawImage(
        img,
        sx - margin,
        sy - margin,
        sw + 2 * margin,
        sh + 2 * margin,
        cx - w / 2 - m,
        bottom - h - m,
        w + 2 * m,
        h + 2 * m,
      );
      return [cx - w / 2, bottom - h, w, h];
    }
    function seat(p, t) {
      const { x, y, deskW: w, table, top } = p;
      const s = w / table[2],
        foot = y + (table[3] - top) * s;
      p.box = [x - w / 2, y - top * s, w, table[3] * s];
      shadow(x, foot, w * 0.46, w * 0.052, 0.13);
      const chair = [106, 670, 440, 495];
      const f = p.side ? 71 : 86;
      sprite(desk, chair, x, foot - 6, f / 440);
      if (!p.state.at)
        for (const dir of [-1, 1]) {
          ctx.save();
          ctx.translate(x + dir * w * 0.067, foot - w * 0.119);
          ctx.rotate(-dir * 0.095 + 0.08 * sin(t * 3 + p.id * 2));
          ctx.scale(w / 217, w / 217);
          rounded(-6, -3, 12, 20, 5, p.side ? "#51434c" : "#2d2d42", "#32243a");
          rounded(-8, 13, 16, 10, 4, p.side ? "#393143" : "#f1f1fb", "#342334", 1.1);
          rounded(-4, 15, 8, 2, 1, p.id === 0 ? "#ffce7c" : p.id === 1 ? "#aabdea" : "#78dfd4");
          ctx.restore();
        }
    }
    function steam(p, t) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineWidth = 1.3;
      for (let i = 0; i < 2; i++) {
        const a = (t * 0.57 + i * 0.5 + p.id * 0.21) % 1;
        const x = p.x + p.deskW * 0.354 + sin(t * 3 + i) * 2.6,
          y = p.y - p.deskW * 0.113 - a * 17;
        ctx.strokeStyle = "rgba(255,255,242," + 0.79 * sin(PI * a) + ")";
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.bezierCurveTo(x + 4, y - 3, x - 4, y - 5, x + 1, y - 9);
        ctx.stroke();
      }
      ctx.restore();
    }
    function table(p, t) {
      const all = p.side ? furn : desk;
      const w = p.deskW / p.table[2];
      sprite(all, p.table, p.x, p.y + (p.table[3] - p.top) * w, w);
      if (p.id !== 2) steam(p, t);
    }
    function laptop(p) {
      const width = p.side ? 42 : 51;
      const cx = p.x + (p.id === 0 ? -1 : 1) * (10 + p.state.slide * (p.side ? 17 : 23));
      shadow(cx, p.y + 3, width * 0.54, 2, 0.16);
      sprite(p.side ? furn : desk, p.pc, cx, p.y + 4, width / p.pc[2]);
    }
    function sleepMarks(p, dt) {
      for (let i = 0; i < 3; i++) {
        const a = (dt * 0.56 + i / 3) % 1;
        ctx.save();
        ctx.globalAlpha = sin(PI * a);
        ctx.translate(p.x + 47 + 16 * a + 3 * sin(a * 5), p.y - 73 - 47 * a);
        ctx.rotate(0.12 * cos(7 * a));
        drawText("Z", 0, 0, 10 + a * 10, "#fff3ce", 3);
        ctx.restore();
      }
    }
    function work(p, t) {
      const { action, dt } = p.state;
      const sleep = action === "sleep";
      const nod = dt < 0.5 ? 6 : dt < 0.85 ? 7 : dt < 1.12 ? 8 : dt < 1.5 ? 6 : dt < 1.76 ? 7 : 8;
      const elapsed = dt;
      const greetingKey =
        p.id === 0
          ? elapsed < 0.28 || elapsed > 1.4
            ? 4
            : 5
          : elapsed < 0.44
            ? 4
            : elapsed < 0.56
              ? 0
              : elapsed < 1.52
                ? 5
                : 0;
      const key =
        action === "idle"
          ? 0
          : sleep
            ? nod
            : action === "wave"
              ? greetingKey
              : taps[floor((t + p.id * 1.41) * (7 + p.id * 0.42)) % taps.length];
      const base = p.y - (key === 8 ? 0.8 * sin(t * 3 + p.id) : 0);
      shadow(p.x, p.y, 44, 2.6, 0.14);
      p.hit = sprite(p.face, p.seated[key], p.x, base, p.scale, p.id === 2 && key >= 7 ? 0 : 3);
      if (sleep && dt > 1.85) sleepMarks(p, dt);
    }
    function walking(p, t) {
      const { x, y, d, right } = p.state.at;
      const phase = d / 15.2,
        key = (right ? 4 : 0) + (floor(phase) % 4);
      const h = (p.id === 1 ? 135 : p.id === 2 ? 128 : 131) + (y - (p.side ? 319 : 490)) * 0.048;
      const scale = h * p.legScale[right ? 1 : 0];
      const bottom = y - 1.25 * (1 - cos((phase - 0.34) * PI));
      shadow(x, y, h * 0.24, 5.6, 0.18);
      p.hit = sprite(right && p.east ? p.east : p.walk, p.steps[key], x, bottom, scale);
    }

    function draw(t, states) {
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      atmosphere(t);
      for (const p of people) p.state = poseAt(p, t, states[p.id]);
      const [claude, zip, gem] = people;
      const left = claude.state.at,
        right = gem.state.at,
        front = zip.state.at;
      if (left && right) {
        const keepApart = 129 * smooth((100 - abs(left.y - right.y)) / 52);
        const adjust = max(0, keepApart - right.x + left.x) / 2;
        left.x -= adjust;
        right.x += adjust;
      }
      for (const p of [claude, gem]) {
        const a = p.state.at;
        if (!a) continue;
        if (front && zip.state.action !== "visit") {
          const near = smooth((138 - abs(a.x - front.x)) / 48);
          a.y -= near * max(0, a.y - front.y + 134);
        }
        a.x = clamp(a.x, 75, 325);
      }
      const back = [claude, gem];
      const near = back.filter((p) => p.state.at && p.state.at.y >= 334);
      const behind = back.filter((p) => p.state.at && p.state.at.y < 334);
      back.forEach((p) => seat(p, t));
      behind.forEach((p) => walking(p, t));
      for (const p of back) {
        table(p, t);
        if (!p.state.at) work(p, t);
        laptop(p);
      }
      near.sort((a, b) => a.state.at.y - b.state.at.y).forEach((p) => walking(p, t));
      seat(zip, t);
      const inFront = zip.state.at && zip.state.at.y > 524;
      if (zip.state.at && !inFront) walking(zip, t);
      table(zip, t);
      if (!zip.state.at) work(zip, t);
      laptop(zip);
      if (inFront) walking(zip, t);

      return people.map((p) => ({ action: p.state.action, x: p.hit[0] + p.hit[2] / 2, y: p.hit[1] }));
    }
    function hit(x, y) {
      if (x >= 145 && x < 254 && y <= 121 && y >= 37) return [0, 1, 2];
      const inside = (rect) =>
        rect && x >= rect[0] && x <= rect[0] + rect[2] && y >= rect[1] && y <= rect[1] + rect[3];
      const order = [people[1], people[2], people[0]];
      const owner = order.find((p) => inside(p.box));
      const friend = order.find(
        (p) => inside(p.hit) && (!owner || y < owner.y - 11 || p.state.at?.y >= (owner.side ? 334 : 524)),
      );
      const target = friend || owner;
      return target ? [target.id] : [];
    }
    return { draw, hit };
  }
  return { assets: [...assets, ...danceAssets], create };
});
