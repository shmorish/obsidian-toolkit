import { App, Keymap, MarkdownRenderChild, Plugin, TFile, setIcon } from "obsidian";
import { MONTHLY_FOLDER, dailySettings, nameFormat, pathOf } from "./calendar";
import { holidays } from "./holidays";
import { moment } from "./templates";

// Monthly ノートの ```habits ブロックを「習慣 × 日付」の表にする。マスは手で塗るように、
// 押すたびに 空 → 斜線（少し） → 塗りつぶし（しっかり） → 空 と変わる。
// 記録はブロックの中に「習慣名: 日 日:2」の形で残すので、プラグインがなくても読める（:2 が塗りつぶし）。
// 「#」で始まる行は見出し。「目標」を含む見出しより下の習慣は名前に青、「生活」を含むなら黄色のマーカーを引く:
//   ```habits
//   # 目標達成に繋がる行動
//   英語: 1 2:2 5
//   # 生活習慣を良くする行動
//   早起き:
//   ```
// 月はノート名（YYYY-MM）から取る。右にはその日の Daily の「Highlight of the Day」（押すと Daily を開く）と、
// Daily のプロパティ satisfaction（1〜5 の満足度）を天気のアイコンで出す（1 が雷、5 が晴れ）。
// Daily に空の ```habits ブロックを置くと、その月の Monthly の習慣を並べ、その日の分だけ押して入れられる（記録は Monthly に書く）
const WEATHER = ["cloud-lightning", "cloud-rain", "cloud", "cloud-sun", "sun"];

type Habit = { name: string; days: Map<number, number>; line: number; group: string };

function parse(src: string): Habit[] {
  const habits: Habit[] = [];
  let group = "";
  src.split("\n").forEach((l, line) => {
    const g = l.match(/^\s*#(.*)/);
    if (g) return void (group = g[1].includes("目標") ? "goal" : g[1].includes("生活") ? "life" : "");
    const m = l.match(/^\s*([^:]+?)\s*:\s*(.*)$/) ?? l.match(/^\s*(\S.*?)\s*$/);
    if (!m) return;
    const days = (m[2] ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => t.split(":").map(Number))
      .map(([d, level]): [number, number] => [d, level === 2 ? 2 : 1]);
    habits.push({ name: m[1], days: new Map(days), line, group });
  });
  return habits;
}

// 見出しの下から次の見出しまでの箇条書きを、空の行を除いてつなぐ
const highlightOf = (text: string) =>
  (text.split(/^## Highlight of the Day\s*$/m)[1] ?? "")
    .split(/^#/m)[0]
    .split("\n")
    .filter((l) => /^\s*[-*]\s/.test(l))
    .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
    .filter(Boolean)
    .join(" / ");

const serialize = (h: Habit) =>
  `${h.name}: ${[...h.days]
    .sort(([a], [b]) => a - b)
    .map(([d, level]) => (level === 2 ? `${d}:2` : d))
    .join(" ")}`.trimEnd();

// 習慣が 1 つ変わったら、ノートの最初の ```habits ブロックの中のその行だけを書き換える
const HABITS_BLOCK = /^```habits\n([\s\S]*?)^```/m;
const save = (app: App, file: TFile, h: Habit) =>
  app.vault.process(file, (text) =>
    text.replace(HABITS_BLOCK, (all, body: string) => {
      const lines = body.split("\n");
      lines[h.line] = serialize(h);
      return "```habits\n" + lines.join("\n") + "```";
    }),
  );

// 習慣名。「朝勉強 30m」のように空白のあとに目安があれば、名前にだけマーカーを引き、目安は小さく添える（表では下の段）
function label(parent: HTMLElement, h: Habit, stacked: boolean) {
  const [, name, note] = h.name.match(/^(.*?)(?:\s+(\S+))?$/)!;
  parent.createSpan({ text: name, cls: `toolkit-habit-name ${h.group}` });
  if (note) parent.createEl(stacked ? "div" : "span", { text: note, cls: "tw:text-xs tw:text-faint" });
}

// 空 → 斜線 → 塗りつぶし → 空
function cycle(h: Habit, d: number) {
  const level = h.days.get(d) ?? 0;
  level === 2 ? h.days.delete(d) : h.days.set(d, level + 1);
  return h.days.get(d) ?? 0;
}

export function registerHabits(plugin: Plugin) {
  const { app } = plugin;

  // Daily の ```weather ブロック。天気のアイコンを 5 つ並べ、押すとプロパティ satisfaction に 1〜5 を入れる（同じのをもう一度押すと消す）
  plugin.registerMarkdownCodeBlockProcessor("weather", (_src, el, ctx) => {
    const file = app.vault.getFileByPath(ctx.sourcePath);
    if (!file) return;
    const row = el.createDiv({ cls: "tw:flex tw:gap-3" });
    const icons = WEATHER.map((icon, i) => {
      const b = row.createDiv({ cls: "toolkit-weather tw:cursor-pointer", attr: { "aria-label": `満足度 ${i + 1}` } });
      setIcon(b, icon);
      b.onclick = () =>
        void app.fileManager.processFrontMatter(file, (fm) => {
          fm.satisfaction = fm.satisfaction === i + 1 ? null : i + 1;
          paint(fm.satisfaction);
        });
      return b;
    });
    const paint = (score: number | null) => icons.forEach((b, i) => b.toggleClass("on", score === i + 1));
    paint(app.metadataCache.getFileCache(file)?.frontmatter?.satisfaction ?? null);
  });
  plugin.registerMarkdownCodeBlockProcessor("habits", async (src, el, ctx) => {
    const name = ctx.sourcePath.split("/").pop()!.replace(/\.md$/, "");
    const daily = await dailySettings(app);

    // Daily なら、その月の Monthly の習慣をその日の分だけ並べる
    const date = moment(name, nameFormat(daily), true);
    if (date.isValid() && pathOf(daily, date) === ctx.sourcePath) {
      const monthly = app.vault.getFileByPath(`${MONTHLY_FOLDER}/${date.format("YYYY-MM")}.md`);
      let body = monthly && (await app.vault.read(monthly)).match(HABITS_BLOCK)?.[1];
      if (!monthly || body == null) return void el.createDiv({ text: "今月の Monthly に習慣がない", cls: "tw:text-faint" });
      const draw = (body: string) => {
        el.empty();
        const row = el.createDiv({ cls: "tw:flex tw:flex-wrap tw:gap-x-5 tw:gap-y-2" });
        for (const h of parse(body)) {
          const item = row.createDiv({ cls: "tw:flex tw:items-center tw:gap-2 tw:cursor-pointer" });
          const cell = item.createDiv({ cls: `toolkit-habit toolkit-habit-${h.days.get(date.date()) ?? 0}` });
          label(item, h, false);
          item.onclick = () => {
            cell.className = `toolkit-habit toolkit-habit-${cycle(h, date.date())}`;
            void save(app, monthly, h);
          };
        }
      };
      draw(body);
      // Monthly 側で押されたり習慣が書き換わったりしたら描き直す（ブロックが消えたら止める）
      const child = new MarkdownRenderChild(el);
      child.registerEvent(
        app.vault.on("modify", async (f) => {
          if (f !== monthly) return;
          const next = (await app.vault.read(monthly)).match(HABITS_BLOCK)?.[1];
          if (next != null && next !== body) draw((body = next));
        }),
      );
      ctx.addChild(child);
      return;
    }

    const habits = parse(src);
    const month = moment(name, "YYYY-MM", true);
    if (!month.isValid()) return void el.createDiv({ text: "habits は Monthly（YYYY-MM.md）か Daily のノートで使う", cls: "tw:text-faint" });
    if (!habits.length) return void el.createDiv({ text: "1 行に 1 つ習慣を書く（例: 早起き）", cls: "tw:text-faint" });

    const today = moment();
    const n = month.daysInMonth();
    const days = Array.from({ length: n }, (_, i) => month.clone().date(i + 1));

    // 押したらその習慣の行を書き換える。Obsidian が描き直すので表はそのまま作り直される
    const toggle = (h: Habit, d: number) => {
      cycle(h, d);
      const file = app.vault.getFileByPath(ctx.sourcePath);
      if (file) void save(app, file, h);
    };

    // 行が日付、列が習慣。今日の行は紫、土曜は青、日曜と祝日は赤（カレンダーと同じ）
    const holiday = await holidays();
    const table = el.createEl("table", { cls: "toolkit-habits tw:text-sm tw:border-collapse" });
    const head = table.createEl("thead").createEl("tr");
    head.createEl("th");
    for (const h of habits) label(head.createEl("th"), h, true);
    head.createEl("th", { cls: "toolkit-habits-highlight" }).createSpan({ text: "Highlight", cls: "tw:text-muted" });
    head.createEl("th").createSpan({ text: "Weather", cls: "tw:text-muted" });

    const body = table.createEl("tbody");
    for (const d of days) {
      const tr = body.createEl("tr");
      const isToday = d.isSame(today, "day");
      tr.createEl("td").createSpan({
        text: d.format("D ddd"),
        cls: isToday
          ? "tw:text-purple tw:font-semibold"
          : holiday[d.format("YYYY-MM-DD")] || d.day() === 0
            ? "tw:text-red"
            : d.day() === 6
              ? "tw:text-blue"
              : "tw:text-muted",
      });
      for (const h of habits) {
        const level = h.days.get(d.date()) ?? 0;
        const cell = tr.createEl("td", { cls: "tw:cursor-pointer", attr: { "aria-label": `${h.name} ${d.format("M/D")}` } });
        cell.createDiv({ cls: `toolkit-habit toolkit-habit-${level} ${isToday ? "toolkit-habit-today" : ""}` });
        cell.onclick = () => toggle(h, d.date());
      }
      const file = app.vault.getAbstractFileByPath(pathOf(daily, d));
      const hl = tr.createEl("td", { cls: "toolkit-habits-highlight" });
      if (file instanceof TFile) {
        const span = hl.createSpan({ text: highlightOf(await app.vault.cachedRead(file)), cls: "tw:cursor-pointer" });
        span.onclick = (evt) => void app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(file);
      }
      const score = Number(file instanceof TFile && app.metadataCache.getFileCache(file)?.frontmatter?.satisfaction) || 0;
      const weather = WEATHER[Math.round(score) - 1];
      const td = tr.createEl("td", { attr: weather ? { "aria-label": `満足度 ${score}` } : {} });
      if (weather) setIcon(td.createDiv({ cls: `toolkit-weather s${Math.round(score)}` }), weather);
    }
  });
}
