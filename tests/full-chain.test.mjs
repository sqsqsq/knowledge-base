import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { packageAccess } from '../scripts/package-access.mjs';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { buildChain } from '../examples/suite/full-chain.mjs';

test('an installed workspace observation reaches an active manifest and the non-SQLite suite recipient', async t => {
  const base = mkdtempSync(join(tmpdir(),'kb-chain-'));
  t.after(() => rmSync(base,{recursive:true,force:true}));
  const [workspace, access, data] = ['workspace','reader','data'].map(name=>join(base,name));
  for (const path of [workspace,access,data]) mkdirSync(path);
  const system32 = join(process.env.SystemRoot,'System32');
  const writerArchive = packageWorkspace(join(base,'pack-w'));
  for (const [pack,path] of [[writerArchive,workspace],[packageAccess(join(base,'pack-r')),access]]) {
    execFileSync(join(system32,'tar.exe'),['-xf',pack,'-C',path]);
  }
  const authored = await buildChain(workspace,data);
  for (const path of [authored.w,authored.k,authored.s,authored.precise,join(data,'posted')]) renameSync(path,path + '-detached');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^path$/i.test(key) && key !== 'KB_GIT_EXE'));
  env.PATH = system32;
  const example = fileURLToPath(new URL('../examples/suite/full-chain.mjs',import.meta.url));
  const read = spawnSync(process.execPath,['--no-experimental-sqlite',example,'read',access,data],{ env, cwd: base, encoding: 'utf8' });
  assert.ifError(read.error);
  assert.equal(read.status,0,read.stderr + read.stdout);
  const report = JSON.parse(read.stdout);
  assert.equal(report.approval,authored.approved);
  assert.equal(report.publication[0].active,report.receipt.old);
  assert.equal(report.receipt.current,report.publication[1].active);
  for (const view of report.publication) {
    assert.equal(view.beforeReadback,'unverified');
    assert.equal(view.readback,'verified');
    assert.equal(view.commitment,'independent');
    assert.equal(view.candidateUnbound,true);
    assert.equal(view.finalReadbackBlocked,true);
    assert.ok(view.candidateReadbacks.length);
    for (const receipt of view.candidateReadbacks) {
      assert.match(receipt.snapshot,/^candidate-/);
      assert.match(receipt.proof,/^[a-f0-9]{64}$/);
    }
    assert.match(view.exactProof,/^[a-f0-9]{64}$/);
  }
  assert.equal(report.observations.length,2);
  const review = report.productionReview;
  assert.deepEqual(review.prepare.gaps, authored.preparationGaps);
  assert.equal(review.review.result,'needs_more');
  assert.deepEqual(review.review.gaps,['两份清单有差异']);
  assert.equal(review.prepare.result,'prepared');
  assert.deepEqual(review.prepare.gaps,['两份清单有差异']);
  assert.equal(review.submissions.length,2);
  assert.ok(review.submissions.every(row => row.result === 'needs_more' && row.gaps.includes('两份清单有差异')));
  assert.equal(review.matters.length,review.submissions.reduce((sum,row) => sum + row.gaps.length,
    review.review.gaps.length + review.prepare.gaps.length));
  assert.ok(review.matters.every(row => row.handling?.reviewer && row.handling.boundary.includes('仅批准并发布返回文字')));
  assert.deepEqual(review.unhandled,[]);
  assert.equal(review.disposition,'returns-only');
  assert.equal(report.receipt.usable,true);
  assert.ok(report.learning.atExpiry.length);
  assert.equal(report.learning.noReplayAfterWithdrawal,true);
  t.diagnostic(JSON.stringify(report));

  await t.test('an unhandled W gap stops before the Git patch is applied', async () => {
    const blockedWriter = join(base,'blocked-writer');
    const blockedData = join(base,'blocked-data');
    mkdirSync(blockedWriter);
    mkdirSync(blockedData);
    execFileSync(join(system32,'tar.exe'),['-xf',writerArchive,'-C',blockedWriter]);
    await assert.rejects(buildChain(blockedWriter,blockedData,{ reviewReturnsOnly: false }), /no Git patch applied/);
    const stopped = JSON.parse(readFileSync(join(blockedData,'exchange','trace.json'),'utf8'));
    assert.equal(stopped.productionReview.disposition,'blocked');
    assert.ok(stopped.productionReview.unhandled.some(row => row.stage === 'prepare' && row.gap === '两份清单有差异'));
    assert.equal(stopped.adoption,undefined);
    const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    const git = (...args) => execFileSync('git.exe',args,{ cwd:join(blockedData,'formal-K'),
      env:{ ...gitEnv, GIT_CONFIG_GLOBAL:'NUL', GIT_CONFIG_NOSYSTEM:'1' }, encoding:'utf8' }).trim();
    assert.equal(git('rev-parse','HEAD'),stopped.baseline);
    assert.equal(git('status','--porcelain'),'');
  });
});
