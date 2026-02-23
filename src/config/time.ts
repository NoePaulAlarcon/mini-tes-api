import { DateTime } from "luxon";
import { APP_TZ } from "./env";

export function nowLocal(): DateTime {
  return DateTime.now().setZone(APP_TZ);
}

export function todayLocalStr(): string {
  return nowLocal().toFormat("yyyy-LL-dd");
}