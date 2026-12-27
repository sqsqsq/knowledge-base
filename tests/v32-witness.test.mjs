import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkEnrollmentWitnesses } from './fixtures/v32/enrollment.mjs';

test('public code witnesses distinguish same return, different action and separate IDs', checkEnrollmentWitnesses);

test('public office sources distinguish delivery, its exception, and an unapproved proposal', () => {
  const read = path => readFileSync(new URL(`../examples/${path}`, import.meta.url), 'utf8');
  const handbook = read('office/inputs/handbook.md');
  assert.match(handbook, /窗口和自助柜均要在发放前核实领用人资格/);
  assert.match(handbook, /纸质签收条仅由窗口发放使用。自助柜生成电子交付记录/);
  assert.match(handbook, /恢复后应当先核对交付记录，再决定是否继续办理/);
  assert.match(read('office/inputs/memo.md'), /拟讨论取消自助领用的资格检查，当前未作决定/);
  const reservation = read('v32/office/reservation.md');
  assert.match(reservation, /自 2026-11-01 起执行，至 2027-02-01 起失效/);
  assert.match(reservation, /预约只保留时间。闭馆期间实际发放前，须同时核对当日值班主管签准和设备值守人员在场/);
  assert.match(reservation, /任一条件未满足则留待核对，不办理发放/);
  assert.match(reservation, /本决定未规定代领与撤销手续/);
});
