/// <reference types="vite/client" />

/**
 * IS_LITE_EDITION 在构建时由 VITE_EDITION=lite 静态注入，
 * 供 Vite / Rollup 在编译期物理剔除发信、在线翻译与外部推送 UI 分支。
 */
export const IS_LITE_EDITION: boolean = import.meta.env.VITE_EDITION === 'lite';

export const EDITION_GITHUB_REPO: string = IS_LITE_EDITION
  ? 'jzPPP3333/maillite-onlyin'
  : 'jzPPP3333/MailLite';
