export interface HelpSection {
  titleKey: string;
  rows: [string, string][]; // [key, valueKey]
}

// 三栏行数尽量相近（避免出现滚动条）
export const HELP_COL1: HelpSection[] = [
  {
    titleKey: "help.summon",
    rows: [
      ["help.summon.tray", "help.summon.trayV"],
      ["help.summon.top", "help.summon.topV"],
      ["help.summon.clip", "help.summon.clipV"],
      ["help.summon.idle", "help.summon.idleV"],
    ],
  },
  {
    titleKey: "help.hang",
    rows: [
      ["help.hang.drag", "help.hang.dragV"],
      ["help.hang.shot", "help.hang.shotV"],
      ["help.hang.note", "help.hang.noteV"],
    ],
  },
  {
    titleKey: "help.history",
    rows: [
      ["help.history.wheel", "help.history.wheelV"],
      ["help.history.stack", "help.history.stackV"],
    ],
  },
];

export const HELP_COL2: HelpSection[] = [
  {
    titleKey: "help.cardOps",
    rows: [
      ["help.cardOps.click", "help.cardOps.clickV"],
      ["help.cardOps.dbl", "help.cardOps.dblV"],
      ["help.cardOps.multi", "help.cardOps.multiV"],
      ["help.cardOps.pin", "help.cardOps.pinV"],
      ["help.cardOps.out", "help.cardOps.outV"],
      ["help.cardOps.ctx", "help.cardOps.ctxV"],
      ["help.cardOps.x", "help.cardOps.xV"],
    ],
  },
  {
    titleKey: "help.entry",
    rows: [
      ["help.entry.note", "help.entry.noteV"],
      ["help.entry.shot", "help.entry.shotV"],
      ["help.entry.notebook", "help.entry.notebookV"],
      ["help.entry.help", "help.entry.helpV"],
    ],
  },
];

export const HELP_COL3: HelpSection[] = [
  {
    titleKey: "help.notes",
    rows: [
      ["help.notes.click", "help.notes.clickV"],
      ["help.notes.editor", "help.notes.editorV"],
      ["help.notes.time", "help.notes.timeV"],
      ["help.notes.check", "help.notes.checkV"],
      ["help.notes.remind", "help.notes.remindV"],
      ["help.notes.bar", "help.notes.barV"],
    ],
  },
  {
    titleKey: "help.notebook",
    rows: [
      ["help.notebook.tabs", "help.notebook.tabsV"],
      ["help.notebook.trash", "help.notebook.trashV"],
    ],
  },
  {
    titleKey: "help.trayMenu",
    rows: [
      ["help.tray.new", "help.tray.newV"],
      ["help.tray.toggles", "help.tray.togglesV"],
      ["help.tray.area", "help.tray.areaV"],
      ["help.tray.misc", "help.tray.miscV"],
    ],
  },
];
