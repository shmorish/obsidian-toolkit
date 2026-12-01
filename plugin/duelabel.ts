import { MarkdownView, Plugin } from "obsidian";
import { dailySettings, nameFormat } from "./calendar";
import { moment } from "./templates";

// Tasks は期限の data-task-due（today / past-3d / future-far など）を実際の今日からの差で付ける。
// Daily ではテーマの「今日」「明日」「期限切れ」をそのページの日付基準にしたいので、ページの日付からの差に付け直す。
// pageMinusToday はページの日付 − 今日（日数）
export function relabel(attr: string, pageMinusToday: number): string | null {
  const m = /^(?:today|(past|future)-(\d+)d|(past|future)-far)$/.exec(attr);
  if (!m) return null;
  const fmt = (d: number) => (d === 0 ? "today" : `${d < 0 ? "past" : "future"}-${Math.abs(d) <= 7 ? `${Math.abs(d)}d` : "far"}`);
  if (m[2]) return fmt((m[1] === "past" ? -1 : 1) * Number(m[2]) - pageMinusToday);
  if (attr === "today") return fmt(-pageMinusToday);
  // ponytail: far は今日から 8 日以上としか分からない。ページの日付から見て「期限切れ」か「予定」か決まるときだけ付け直す
  if (m[3] === "future") return 8 - pageMinusToday >= 2 ? "future-far" : null;
  return -8 - pageMinusToday <= -1 ? "past-far" : null;
}

export function registerDueLabels(plugin: Plugin) {
  const { app } = plugin;
  app.workspace.onLayoutReady(async () => {
    const daily = await dailySettings(app);
    const pageDate = (el: HTMLElement) => {
      const view = app.workspace.getLeavesOfType("markdown").map((l) => l.view).find((v) => v.containerEl.contains(el));
      const file = view instanceof MarkdownView ? view.file : null;
      const date = file ? moment(file.basename, nameFormat(daily), true) : null;
      return date?.isValid() ? date : null;
    };
    const fix = (root: Element) => {
      for (const el of root.querySelectorAll<HTMLElement>(".plugin-tasks-query-result .task-due[data-task-due]")) {
        const page = pageDate(el);
        if (!page) continue;
        el.dataset.tasksDue ??= el.dataset.taskDue; // Tasks が付けた元の値。何度なぞっても元から計算する
        const next = relabel(el.dataset.tasksDue!, page.diff(moment().startOf("day"), "days"));
        if (next) el.dataset.taskDue = next;
      }
    };
    const observer = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof Element) fix(n);
    });
    observer.observe(app.workspace.containerEl, { childList: true, subtree: true });
    plugin.register(() => observer.disconnect());
    fix(app.workspace.containerEl);
  });
}
