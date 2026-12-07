export type MailTargetLang = 'zh-CN' | 'en';

const RE_IGNORE_HTML_BLOCKS = /<(script|style|head|svg)[^>]*>[\s\S]*?<\/\1>/gi;
const RE_BLOCK_END_TAGS = /<\/(p|div|tr|li|h[1-6]|blockquote|section|article)>|<br\s*\/?>/gi;
const RE_ANY_TAG = /<[^>]+>/g;
const RE_URL_NOISE = /https?:\/\/[^\s<>"')\]}]+/gi;
const RE_EMAIL_NOISE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const RE_HAN = /\p{Script=Han}/u;
const RE_KANA = /\p{Script=Hiragana}|\p{Script=Katakana}/u;
const RE_HANGUL = /\p{Script=Hangul}/u;
const RE_LETTER = /\p{L}/u;

export function extractSampleTextForLang(
  subject?: string,
  textBody?: string,
  htmlBody?: string
): string {
  let body = (textBody || '').trim();
  if (!body && htmlBody && htmlBody.trim()) {
    body = htmlBody
      .replace(RE_IGNORE_HTML_BLOCKS, ' ')
      .replace(RE_BLOCK_END_TAGS, '\n')
      .replace(RE_ANY_TAG, ' ');
  }
  const combined = `${subject || ''}\n${body}`
    .replace(RE_URL_NOISE, ' ')
    .replace(RE_EMAIL_NOISE, ' ');
  return Array.from(combined).slice(0, 1500).join('');
}

/**
 * 自动识别邮件翻译方向：
 * - 中文为主（含中夹英文品牌名/账号名）-> 译为英文 ('en')
 * - 英文/日文/韩文及其他外文为主（含外文邮件开头带中文收件人称呼）-> 译为简体中文 ('zh-CN')
 */
export function detectMailTargetLang(
  subject?: string,
  textBody?: string,
  htmlBody?: string
): MailTargetLang {
  const sample = extractSampleTextForLang(subject, textBody, htmlBody);
  let hanCount = 0;
  let kanaCount = 0;
  let hangulCount = 0;
  let otherLetterCount = 0;

  for (const ch of sample) {
    if (RE_HAN.test(ch)) {
      hanCount++;
    } else if (RE_KANA.test(ch)) {
      kanaCount++;
    } else if (RE_HANGUL.test(ch)) {
      hangulCount++;
    } else if (RE_LETTER.test(ch)) {
      otherLetterCount++;
    }
  }

  if (hanCount === 0) return 'zh-CN';
  if (kanaCount >= 3 && kanaCount / (hanCount + kanaCount) >= 0.12) {
    return 'zh-CN';
  }
  if (hangulCount > hanCount) return 'zh-CN';
  if (otherLetterCount === 0) return 'en';
  if (hanCount === 1 && otherLetterCount >= 3) return 'zh-CN';

  return hanCount * 3.5 >= otherLetterCount ? 'en' : 'zh-CN';
}

/**
 * 判断本地或历史已缓存译文是否为旧版固定译中文留下的“中译中”同语种脏缓存。
 */
export function isStaleSameLangTranslation(params: {
  origSubject?: string;
  origText?: string;
  origHTML?: string;
  transSubject?: string;
  transBody?: string;
  transHTML?: string;
}): boolean {
  const wantTarget = detectMailTargetLang(
    params.origSubject,
    params.origText,
    params.origHTML
  );
  if (wantTarget !== 'en') return false;

  const hasTrans = Boolean(
    (params.transSubject && params.transSubject.trim()) ||
      (params.transBody && params.transBody.trim()) ||
      (params.transHTML && params.transHTML.trim())
  );
  if (!hasTrans) return false;

  const cachedTarget = detectMailTargetLang(
    params.transSubject,
    params.transBody,
    params.transHTML
  );
  return cachedTarget === 'en';
}
