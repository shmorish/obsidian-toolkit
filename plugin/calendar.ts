import { App, Component, Keymap, TFile, normalizePath } from "obsidian";
import type { Moment } from "moment";
import { holidays } from "./holidays";
import { askOneOnOne } from "./oneonone";
import { fill, moment } from "./templates";

// 左サイドバーの一番上（アイコン行の下、フォルダ一覧の上）に埋め込む月カレンダー。日付をクリックすると、その日の Daily ノートを開く（なければ作る）。
// Daily ノートの置き場所・名前の形式・テンプレートは、コアの「デイリーノート」の設定をそのまま使う
type Daily = { folder: string; format: string; template: string };

export async function dailySettings(app: App): Promise<Daily> {
  let s: Partial<Daily> = {};
  try {
    s = JSON.parse(await app.vault.adapter.read(`${app.vault.configDir}/daily-notes.json`));
  } catch {
    // 未設定ならファイルがない。コアと同じ既定値を使う
  }
  return { folder: s.folder ?? "", format: s.format || "YYYY-MM-DD", template: s.template ?? "" };
}

export const pathOf = (d: Daily, date: Moment) => normalizePath(`${d.folder}/${date.format(d.format)}.md`);
// 形式は「YYYY/MM/YYYY-MM-DD」のようにフォルダを含められる。ノート名の部分（最後の「/」の後）の形式
export const nameFormat = (d: Daily) => d.format.split("/").pop()!;

// 開いているノートが Daily ならその日付。Daily でなければ null
function dateOf(d: Daily, file: TFile | null): Moment | null {
  if (!file || file.extension !== "md") return null;
  const date = moment(file.basename, nameFormat(d), true);
  return date.isValid() && pathOf(d, date) === file.path ? date : null;
}

async function createDaily(app: App, d: Daily, date: Moment): Promise<TFile> {
  const path = pathOf(d, date);
  const dir = path.slice(0, path.lastIndexOf("/"));
  if (dir && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
  const tpl = d.template && app.metadataCache.getFirstLinkpathDest(d.template, "");
  return app.vault.create(path, tpl ? fill(await app.vault.read(tpl), date.format(nameFormat(d)), date, nameFormat(d)) : "");
}

// Monthly ノートは 02_Monthly/YYYY/YYYY-MM.md。なければテンプレートを、その月の日付で埋めて作る
// （空で作るとフォルダのテンプレートが今日の日付で埋めてしまうので、中身つきで作る）
const MONTHLY_FOLDER = "02_Monthly";
const MONTHLY_TEMPLATE = "90_Templates/Monthly";
export const monthlyPath = (month: Moment) => normalizePath(`${MONTHLY_FOLDER}/${month.format("YYYY")}/${month.format("YYYY-MM")}.md`);

async function openMonthly(app: App, month: Moment, newTab: ReturnType<typeof Keymap.isModEvent>) {
  const path = monthlyPath(month);
  let file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) {
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
    const tpl = app.metadataCache.getFirstLinkpathDest(MONTHLY_TEMPLATE, "");
    file = await app.vault.create(path, tpl ? fill(await app.vault.read(tpl), month.format("YYYY-MM"), month) : "");
  }
  await app.workspace.getLeaf(newTab).openFile(file as TFile);
}

export class Calendar extends Component {
  private month = moment().startOf("month");
  private el = createDiv({ cls: "tw:flex-none tw:px-3 tw:pt-1 tw:pb-3 tw:border-b tw:border-border" });

  constructor(private app: App) {
    super();
  }

  onload() {
    // タブを切り替えても残るよう、左サイドバーの最初のタブ群の、アイコン行と中身の間に置く。
    // タブを並べ替えると Obsidian が DOM を組み直すので、レイアウトが変わるたびに置き直す
    const place = () => {
      const tabs = this.app.workspace.containerEl.querySelector(".mod-left-split > .workspace-tabs");
      const body = tabs?.querySelector(":scope > .workspace-tab-container");
      if (tabs && body && this.el.nextElementSibling !== body) tabs.insertBefore(this.el, body);
    };
    this.registerEvent(this.app.workspace.on("layout-change", place));
    place();

    const redraw = () => void this.render();
    this.registerEvent(this.app.vault.on("create", redraw));
    this.registerEvent(this.app.vault.on("delete", redraw));
    this.registerEvent(this.app.vault.on("rename", redraw));
    this.registerEvent(this.app.workspace.on("file-open", redraw));
    // 日付が変わったら「今日」の印を動かす
    let today = moment().format("YYYYMMDD");
    this.registerInterval(
      window.setInterval(() => {
        const now = moment().format("YYYYMMDD");
        if (now !== today) {
          today = now;
          redraw();
        }
      }, 60_000),
    );
    void this.render();
  }

  onunload() {
    this.el.remove();
  }

  private async render() {
    const [d, holiday] = await Promise.all([dailySettings(this.app), holidays()]);
    const active = dateOf(d, this.app.workspace.getActiveFile());
    const el = this.el;
    el.empty();

    const head = el.createDiv({ cls: "tw:flex tw:items-center tw:mb-2" });
    // 年月を押すと、その月の Monthly ノートを開く
    const title = head.createDiv({ cls: "tw:flex-1" }).createDiv({
      cls: "tw:inline-flex tw:items-baseline tw:gap-2 tw:cursor-pointer",
      attr: { "aria-label": "この月の Monthly を開く" },
    });
    title.createSpan({ text: this.month.format("YYYY"), cls: "tw:text-sm tw:text-muted" });
    title.createSpan({ text: this.month.format("M月"), cls: "tw:text-lg tw:font-semibold tw:text-purple" });
    const month = this.month.clone();
    title.onclick = (evt) => void openMonthly(this.app, month, Keymap.isModEvent(evt));
    const nav = (icon: string, label: string, to: () => Moment) => {
      const b = head.createDiv({ cls: "clickable-icon", attr: { "aria-label": label } });
      b.setText(icon);
      b.onclick = () => {
        this.month = to();
        void this.render();
      };
    };
    nav("‹", "前の月", () => this.month.clone().subtract(1, "month"));
    nav("今日", "今月", () => moment().startOf("month"));
    nav("›", "次の月", () => this.month.clone().add(1, "month"));

    const grid = el.createDiv({ cls: "tw:grid tw:grid-cols-7 tw:gap-y-1 tw:text-center tw:text-sm" });
    // 土曜は青、日曜と祝日は赤（前後の月の日は薄いまま）
    const tint = (day: number) => (day === 0 ? "tw:text-red" : day === 6 ? "tw:text-blue" : "");
    moment.weekdaysMin(true).forEach((w, i) =>
      grid.createDiv({ text: w, cls: `tw:text-xs ${tint(moment().weekday(i).day()) || "tw:text-faint"}` }),
    );

    const end = this.month.clone().endOf("month").endOf("week");
    for (const day = this.month.clone().startOf("week"); day.isSameOrBefore(end, "day"); day.add(1, "day")) {
      const date = day.clone();
      const file = this.app.vault.getAbstractFileByPath(pathOf(d, date));
      const name = holiday[date.format("YYYY-MM-DD")];
      const cell = grid.createDiv({
        attr: name ? { "aria-label": name } : {},
        cls: [
          "tw:py-1 tw:rounded tw:cursor-pointer tw:hover:bg-secondary",
          !date.isSame(this.month, "month") ? "tw:text-faint" : name ? "tw:text-red" : tint(date.day()) || "tw:text-muted",
          active?.isSame(date, "day") ? "tw:bg-secondary" : "",
        ].join(" "),
      });
      // 今日は紫の丸に白い数字
      cell.createDiv({
        text: String(date.date()),
        cls: `tw:mx-auto tw:size-7 tw:grid tw:place-items-center tw:rounded-full ${
          date.isSame(moment(), "day") ? "tw:bg-purple tw:text-white tw:font-semibold" : ""
        }`,
      });
      // ノートがある日だけ点を出す（ない日も同じ高さを取って並びを揃える）
      cell.createDiv({ cls: `tw:mx-auto tw:mt-1 tw:size-1 tw:rounded-full ${file ? "tw:bg-muted" : ""}` });
      cell.onclick = (evt) => void this.openDaily(d, date, Keymap.isModEvent(evt));
    }

    const oneOnOne = el.createEl("button", { text: "＋ 1on1", cls: "tw:mt-3 tw:w-full" });
    oneOnOne.onclick = () => askOneOnOne(this.app);
  }

  private async openDaily(d: Daily, date: Moment, newTab: ReturnType<typeof Keymap.isModEvent>) {
    const file = this.app.vault.getAbstractFileByPath(pathOf(d, date));
    await this.app.workspace.getLeaf(newTab).openFile(file instanceof TFile ? file : await createDaily(this.app, d, date));
  }
}
