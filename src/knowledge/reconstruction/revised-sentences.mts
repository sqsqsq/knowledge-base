// A restriction that a rewritten sentence no longer makes. Every word of it can recur in the new text while the matter it
// ruled out now stands there as something that is done, so clauses are compared one by one. This finds a place to look at,
// never a verdict. A restriction whose matter is not mentioned at all any more is mostly a rewording and is not reported.

import { overlap } from './source-distinctions.mjs';

const prohibition = /不(?:(?:再|予|能|会|应|要|允许|得|准|许|可以|可(?![以用见靠达读写]))+(?:受理|接受|办理|批准|支持|提供|开放)?|受理|接受)|禁止|严禁|谢绝|拒绝|无法|\b(?:must not|may not|can(?:no|')t|cannot|never|no longer)\b/iu;
// In front of 时 or 的 a plain negation names the case, not what is ruled out in it. 未 and 没有 tell a state.
const negation = /(?:不(?!同|仅|只|论|管|必|需|用|超过|多于|少于|高于|低于|早于|晚于|足|满)|\bnot\b|n't\b)(?!.*(?:时|的|者|则|即))/iu;
const single = /(?<!不)仅限?|(?<!不)只(?:有|能|限|可|对|在)?(?!要)|唯一|\bonly\b/iu;
// Any of these can keep a restriction in other words.
const exclusive = /(?<!不)[只仅](?!要)|唯一|除|以外|最[长多晚迟大高]|至多|以内|\b(?:only|unless|except|until|before|at most)\b/iu;
const denial = /禁|拒|停|驳|退回|关闭|取消|作废|无效|终止|冻结|报错|✗|\b(?:no|up to|instead|refus\w*|reject\w*|denied|disabled)\b/iu;
const limiting = /不(?!仅|只)|未|无|非|没|须|必|才|\b(?:not|never|must|cannot|without)\b|n't\b/iu;
const bounded = /^(?:超过|多于|高于|晚于|大于|少于|低于|早于|小于|exceed)/iu;
const quantity = /^[\d一二两三四五六七八九十百千半]+\s*[\p{Script=Han}a-z]{1,6}$/iu;
// 无法连接时 and 不能识别的 name the case.
const unable = /^(?:当|如果?|若|when\s|if\s)?\s*(?:不能|无法|不可|cannot|can't)(?=[^，,]*(?:(?<![同临实随按及小])时(?![间段限])|的\S{1,8}(?:按|返回|归|走|转|由|在|会|则|就|要|需|须|应|均|都)|者\S))/iu;
// 未付款不能发货 and 付款后才能发货 say the same, 先发货后付款 does not.
const unmet = /未(?!成年)|没|(?<![目当以])前(?![台端])|以外|之外|\b(?:before|without|unless|until)\b/iu;
const awaited = /(?:未经?|没有?)(?!成年)(\p{Script=Han}{2})|(\p{Script=Han}{2,4})(?:以外|之外|(?<![目当以])前(?![台端]))|\b(?:before|without|until)\s+(\w+)/iu;
const renamed = /改(?:为|成|称|叫)|换成|更名为|\b(?:renamed|replaced by|changed to)\b/iu;
const still = /仍|依旧|依然|\bstill\b/iu;
const released = /无需|无须|不必|不需|不用|[补免]|后再|\bno\b/iu;
const excepted = /除外|除了?|\bexcept(?: for)?\b/iu;
const sentences = (text: string) => text.split(/[。；;！!？?\r\n]|\.\s/u).map(row => row.trim()).filter(Boolean);
const clausesOf = (text: string) => text.split(/[，,：:]/u).map(row => row.trim()).filter(Boolean);
// Half of the wording is enough to recognize a matter that was put differently.
const same = (matter: string, text: string) => overlap(matter, text) >= 0.5;

/** `now` is the clause that goes on to speak of what `was` ruled out. */
export type Lifted = { was: string; now: string };
/** Sentences of the same object, and those of others, which count only where they name what the restriction is about. */
export type Standing = { own: readonly string[]; elsewhere?: readonly { text: string; about?: string }[]; name?: string };

/** What a clause rules out usually follows the word that says so. Otherwise it is the subject: 改日不允许。 */
function split(clause: string, turn: RegExp) {
  const { index, 0: { length } } = turn.exec(clause)!;
  const [subject, rest] = [clause.slice(0, index).trim(), clause.slice(index + length).trim()];
  return overlap(rest, rest) ? { subject, matter: rest } : { subject: '', matter: subject };
}

/** Leaves out the longest wording a clause shares with the subject, whose own 非, 未 or 停 limits nothing. */
function without(clause: string, whole: string) {
  const subject = whole.slice(0, 60);
  for (let length = subject.length; length > 1; length--) for (let at = 0; at + length <= subject.length; at++) {
    const shared = subject.slice(at, at + length);
    if (shared.trim().length === length && clause.includes(shared)) return clause.replace(shared, ' ');
  }
}

/** 付款后 and 须先付款 make it come first. 付款方式由客户选择 only speaks of it. */
function leads(text: string, first: string) {
  const at = text.toLowerCase().indexOf(first.toLowerCase());
  return at >= 0 && (/^(?:\p{Script=Han}{0,4}(?:后(?![续补])|才|方可|通过|合格)|\s+(?:is\s+)?(?:required|first|must))/iu.test(text.slice(at + first.length)) ||
    /(?:先|须|需|必|经|凭|由)\p{Script=Han}{0,3}$|\b(?:after|once|needs?|requires?|must)\b[^.,;]{0,20}$/iu.test(text.slice(0, at)));
}

/** Every clause that makes a restriction. */
export function restrictions(text: string) {
  return sentences(text).flatMap(clausesOf).filter(was => !unable.test(was)).flatMap(was => {
    const turn = [prohibition, negation, single].find(row => row.test(was));
    const { subject, matter } = turn ? split(was, turn) : { subject: '', matter: '' };
    // 仅限三十天 is a measure, and saying it without 仅限 leaves it one.
    return matter && !bounded.test(matter) && !(turn === single && quantity.test(matter)) && !(turn === negation && !subject && !was.startsWith(turn.exec(was)![0])) ? [{ was, subject, matter, only: turn === single }] : [];
  });
}

export function lifted(before: string, { own, elsewhere = [], name = '' }: Standing): Lifted[] {
  const rowsOf = (texts: readonly string[]) => texts.flatMap(sentences).map(text => ({ text, parts: clausesOf(text) }));
  const [mine, others] = [rowsOf(own), elsewhere.map(row => ({ about: row.about ?? '', rows: rowsOf([row.text]) }))];
  return restrictions(before).flatMap(({ was, subject, matter, only }) => {
    // A word the restriction itself speaks of, as in 不得取消, keeps nothing unless the clause has one more of it.
    const own = (subject + ' ' + matter).toLowerCase();
    const finds = (pattern: RegExp, text: string, known = own) => [...text.matchAll(new RegExp(pattern, 'giu'))].find(([word], _, all) =>
      all.filter(([other]) => other === word).length >= known.split(word.toLowerCase()).length);
    /** Whether a clause still refuses this: yes, no, or only for something else. */
    const refuses = (clause: string) => {
      if (clause.includes(was)) return true;
      const shared = without(clause, subject);
      const rest = shared ?? clause;
      const known = shared === undefined ? own : matter.toLowerCase();
      if (finds(exclusive, rest, known)) return true;
      const turn = [prohibition, negation, denial].find(row => finds(row, rest, known));
      if (!turn) return false;
      const { index, 0: { length } } = finds(turn, rest, known)!;
      const [ahead, after] = [rest.slice(0, index), rest.slice(index + length)];
      if (turn !== denial && overlap(after, after) && !same(after, was)) return false;
      return shared !== undefined || !subject || !overlap(ahead, ahead) || same(ahead, was) ? true : undefined;
    };
    /** 一律不允许 leans on the clause next to it. 充值后不退 speaks of something else. */
    const leans = (clause: string) => {
      const turn = [prohibition, negation, denial].find(row => finds(row, clause));
      const after = turn && clause.slice(finds(turn, clause)!.index + finds(turn, clause)![0].length);
      return after !== undefined && (!/\p{L}/u.test(after) || same(after, was)) && refuses(clause) === true;
    };
    const first = awaited.exec(subject)?.slice(1).find(Boolean);
    /** What had to come first still does. */
    const ordered = (text: string, part: string) => {
      if (!first || unmet.test(part) || released.test(text) || !leads(text, first)) return false;
      const at = [...matter].map((_, index) => text.indexOf(matter.slice(index, index + 2))).filter(index => index >= 0);
      return text.includes(first) && text.indexOf(first) < Math.min(...at);
    };
    const about = mine.flatMap(({ text, parts }) => parts.flatMap((part, at) => {
      if (!same(matter, part)) return [];
      if (only) return [{ part, kept: [exclusive, denial, limiting].some(row => row.test(without(part, subject) ?? part) || row.test(text)) }];
      // The refusal may stand one clause away, as long as it does not refuse something else.
      const beside = [parts[at - 1], parts[at + 1]].some(next => next && (excepted.test(next) ? same(next.replace(excepted, ''), was) :
        !exclusive.test(next) && leans(next)));
      const kept = refuses(part);
      return [{ part, kept: beside || ordered(text, part) || kept }];
    }));
    const now = about.find(row => row.kept === false)?.part;
    if (now === undefined || about.some(row => row.kept === true)) return [];
    // 代办改为委托办理。珍本仍不允许委托办理。
    const names = about.flatMap(({ part }) => part.split(renamed)[1] ?? []);
    if (subject && mine.some(({ parts }) => parts.some(part => still.test(part) && prohibition.test(part) && without(part, subject) !== undefined && names.some(name => same(name, part))))) return [];

    // Another object speaks for this one only if it names it.
    const moved = (subject || name) && others.some(({ about, rows }) => rows.some(({ parts }) => parts.some(part =>
      same(matter, part) && refuses(part) === true && (without(about + ' ' + part, subject || name) !== undefined))));
    return moved ? [] : [{ was, now }];
  });
}
