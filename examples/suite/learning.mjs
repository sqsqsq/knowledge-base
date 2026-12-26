import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checksum, saveJson } from './host.mjs';

function changed(prior, fresh) {
  if (!prior || prior.authority !== fresh.authority) return [];
  const keys = new Map(prior.items.map(item => [item.id, item.digest]));
  return fresh.items.filter(item => keys.get(item.id) !== item.digest).map(item => item.id);
}

function savedProgress(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function openLearning({ installation, personalDirectory, authorize, provider }) {
  const root = realpathSync(personalDirectory);
  const api = await import(pathToFileURL(join(resolve(installation), 'kit/api/access.mjs')).href);
  const preferred = provider ?? api.installationV2(installation);
  const request = api.assemble(() => { throw new Error('续学需要定向读取'); }, preferred);
  let recent;
  const lookup = (policy, topic, purpose, values) => request({ v: 'kb.consume/2', requestId: 'lesson',
    op: 'prepare', target: policy.target, goal: topic, purpose, scope: [], changes: [],
    ...(policy.at ? { eventAt: policy.at } : {}), ...(values ? { values } : {}) });
  const privateFile = reader => join(root, 'lesson-' + checksum(reader) + '.json');

  function learn({ topic, mode = 'introduce', exercise, resume = false, remember = false }) {
    const policy = authorize();
    if (!policy?.reader || !policy.target) return { status: 'denied', gaps: [] };
    if (typeof topic !== 'string' || !topic.trim()) return { status: 'needs_topic', gaps: ['请选择要查证的主题'] };
    if (!['explain', 'introduce', 'practice'].includes(mode)) throw new Error('无效的学习方式');
    // Practice prompts come from a trainer or the current learner's exercise request.
    const consent = policy.personalStorage === true;
    const file = privateFile(policy.reader);
    const last = resume && consent ? savedProgress(file) : recent;
    const response = lookup(policy, topic, mode === 'explain' ? 'explain' : 'learn',
      mode === 'practice' ? exercise?.values : undefined);
    const view = response.grounding;
    if (!view?.items.length) {
      recent = undefined;
      return { status: response.status, gaps: response.gaps, next: '重新确认材料或主题' };
    }
    const readerKey = checksum(policy.reader);
    const sameLesson = last && last.topic === topic && last.reader === readerKey && last.authority === view.authority;
    const refreshed = sameLesson && view.complete ? changed(last, view) : [];
    const removed = sameLesson && view.complete && last.items.some(item => !view.items.some(now => now.id === item.id));
    const retained = sameLesson && view.complete && !removed && !refreshed.length;
    const progress = { topic, reader: readerKey, authority: view.authority, snapshot: response.snapshot,
      items: view.items, practice: retained ? last.practice : undefined, attempts: retained ? last.attempts ?? [] : [] };
    const grounding = view.complete ? checksum(JSON.stringify([view.authority,
      view.items.map(item => [item.id, item.digest]).sort(),
    ])) : undefined;
    const refs = response.registration.rules.map(row => row.ref);
    const practice = mode === 'practice' && grounding && exercise?.grounding === grounding && typeof exercise.question === 'string' &&
      exercise.id && exercise.id !== progress.practice?.id && !progress.attempts.some(row => row.id === exercise.id) && (!exercise.basis || exercise.basis.every(id => view.items.some(item => item.id === id))) &&
      (!resume || retained) ? { id: exercise.id, question: exercise.question, independent: exercise.independent === true } : undefined;
    if (practice) progress.practice = { id: practice.id, independent: practice.independent };
    recent = progress;
    if (remember && consent && view.complete) saveJson(file, progress);
    return { status: response.status, mode, snapshot: response.snapshot, gaps: response.gaps, refreshed, grounding,
      continued: !!retained && resume, exercise: practice,
      ...(mode === 'practice' ? { sources: refs } : { findings: response.findings }),
      ...(mode === 'practice' && !practice ? { next: '先重读当前材料，再选择不同的练习' } : {}) };
  }

  // The authenticated teaching host calls this after it observes an actual attempt.
  function observeAttempt(id, { usedHint, remember = false }) {
    const policy = authorize();
    const prior = recent;
    if (!policy?.reader || !prior || prior.reader !== checksum(policy.reader) || prior.practice?.id !== id ||
        typeof usedHint !== 'boolean' || prior.attempts.some(row => row.id === id)) return undefined;
    const view = lookup(policy, prior.topic, 'learn').grounding;
    if (!view?.complete || view.authority !== prior.authority || changed(prior, view).length ||
        prior.items.some(item => !view.items.some(now => now.id === item.id))) return undefined;
    const observed = { id, assistance: usedHint || !prior.practice.independent ? 'guided' : 'independent' };
    prior.attempts.push(observed);
    if (remember && policy.personalStorage === true) saveJson(privateFile(policy.reader), prior);
    return observed;
  }

  return { learn, observeAttempt };
}
