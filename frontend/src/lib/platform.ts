import type { Platform } from "../whatsnew/releases";

export const ANDROID = import.meta.env.VITE_TARGET === "android";
export const PLATFORM: Platform = ANDROID ? "android" : "web";
