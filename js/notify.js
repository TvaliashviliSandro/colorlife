// Daily streak reminders (Android app only), as local notifications: the phone
// schedules them itself, so there's no server and nothing leaves the device.
// Every time the app opens or a daily is finished, the next week of reminders is
// rescheduled for 19:00 with up-to-date text:
//   · today, if today's daily isn't done yet: "your streak ends tonight"
//   · tomorrow, if today's isn't done: "you missed a day, repair it"; otherwise "keep it going"
//   · later days: "today's puzzle is ready"
import { NATIVE } from "./monetize.js";
import { shiftDate, currentDailyStreak, repairableStreak, freeRepairLeft, REPAIR_COST } from "./store.js";

const HOUR = 19;
const IDS = [101, 102, 103, 104, 105, 106, 107];
const plugin = () => (NATIVE ? window.Capacitor?.Plugins?.LocalNotifications : null);
export const canRemind = () => !!plugin();

// Asks Android for permission (Android 13+ shows its own popup). Resolves true if allowed.
export async function askReminderPermission() {
  const LN = plugin();
  if (!LN) return false;
  try {
    let p = await LN.checkPermissions();
    if (p.display === "prompt" || p.display === "prompt-with-rationale") p = await LN.requestPermissions();
    return p.display === "granted";
  } catch (_) { return false; }
}

const at = (date, hour) => { const [y, m, d] = date.split("-").map(Number); return new Date(y, m - 1, d, hour, 0, 0); };
const days = (n) => `${n}-day streak`;

export async function scheduleReminders(S, today) {
  const LN = plugin();
  if (!LN) return;
  try {
    await LN.cancel({ notifications: IDS.map((id) => ({ id })) });
    if (!S.reminders) return;
    if ((await LN.checkPermissions()).display !== "granted") return;
    const doneToday = !!S.daily.results[today];
    const streak = currentDailyStreak(S, today);
    const broken = repairableStreak(S, today);
    const list = [];
    for (let i = 0; i < IDS.length; i++) {
      const date = shiftDate(today, i), when = at(date, HOUR);
      if (when.getTime() < Date.now() + 60_000) continue;
      let title = "Today's puzzle is ready", body = "A new daily Color Life puzzle is waiting. One minute, one board.";
      if (i === 0) {
        if (doneToday) continue;
        if (broken) {
          title = "Repair your streak today";
          body = `You missed yesterday. Your ${days(broken)} can still be saved, ${freeRepairLeft(S, today) ? "free this month" : `for ${REPAIR_COST} coins`}.`;
        } else if (streak > 0) {
          title = `Your ${days(streak)} ends at midnight`;
          body = "Solve today's daily puzzle to keep it going.";
        }
      } else if (i === 1) {
        if (doneToday) { title = `Keep your ${days(streak)} going`; body = "Tomorrow's puzzle is ready. Don't break the chain!"; }
        else if (streak > 0 || broken) {
          title = "Your streak broke, but you can repair it";
          body = `Open Color Life today to save your ${days(Math.max(streak, broken))}.`;
        }
      }
      list.push({
        id: IDS[i], title, body, smallIcon: "ic_stat_notify", iconColor: "#8AA4F4",
        schedule: { at: when, allowWhileIdle: true }, isExactNotification: false,
      });
    }
    if (list.length) await LN.schedule({ notifications: list });
  } catch (_) { /* reminders are a nice-to-have: never break the game over them */ }
}
