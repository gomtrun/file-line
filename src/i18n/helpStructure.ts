export interface HelpSection {
  titleKey: string;
  rows: [string, string][]; // [key, valueKey]
}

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
      ["help.hang.clip", "help.hang.clipV"],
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
      ["help.cardOps.pin", "help.cardOps.pinV"],
      ["help.cardOps.out", "help.cardOps.outV"],
      ["help.cardOps.entry", "help.cardOps.entryV"],
      ["help.cardOps.ctx", "help.cardOps.ctxV"],
      ["help.cardOps.x", "help.cardOps.xV"],
    ],
  },
  {
    titleKey: "help.countdown",
    rows: [
      ["help.countdown.dbl", "help.countdown.dblV"],
      ["help.countdown.bar", "help.countdown.barV"],
      ["help.countdown.tab", "help.countdown.tabV"],
    ],
  },
];

export const HELP_COL3: HelpSection[] = [
  {
    titleKey: "help.trayMenu",
    rows: [
      ["help.tray.newNote", "help.tray.newNoteV"],
      ["help.tray.newTodo", "help.tray.newTodoV"],
      ["help.tray.newCountdown", "help.tray.newCountdownV"],
      ["help.tray.notebook", "help.tray.notebookV"],
      ["help.tray.autostart", "help.tray.autostartV"],
      ["help.tray.size", "help.tray.sizeV"],
    ],
  },
  {
    titleKey: "help.todoCard",
    rows: [
      ["help.todo.click", "help.todo.clickV"],
      ["help.todo.dbl", "help.todo.dblV"],
      ["help.todo.check", "help.todo.checkV"],
      ["help.todo.remind", "help.todo.remindV"],
      ["help.todo.tab", "help.todo.tabV"],
    ],
  },
];
