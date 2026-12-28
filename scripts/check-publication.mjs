import { readFile, readdir, writeFile, mkdir, mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { files } from './publish-files.mjs';

// Synthetic fixture only. Never read or search actual private documents.
const marker = `SYNTHETIC_PRIVATE_SENTINEL_${randomUUID()}`;
const publicFixture = resolve('public/publication-check.personal.json');
await mkdir('local-data', { recursive: true });
const fixtureDirectory = await mkdtemp('local-data/publication-check-');
try {
  await writeFile(`${fixtureDirectory}/directory.personal.json`, JSON.stringify({ synthetic: marker }), { flag:'wx' });
  await writeFile(publicFixture, JSON.stringify({ synthetic: marker }), { flag:'wx' });
  try {
    const check = spawnSync(process.execPath,['scripts/check-public.mjs'],{encoding:'utf8'});
    if(check.error)throw check.error;
    assert.notEqual(check.status,0,'Unexpected private public asset must stop the build');
    assert.match(check.stderr,/unexpected file/,'Failure must come from the asset guard');
  } finally { await unlink(publicFixture); }
  const prepare=spawnSync(process.execPath,['scripts/prepare-publish.mjs'],{encoding:'utf8'});
  if(prepare.error)throw prepare.error;
  assert.equal(prepare.status,0,prepare.stderr);
  const found=[];
  async function inspect(root,path=root){
    for(const entry of await readdir(path,{withFileTypes:true})){
      const target=resolve(path,entry.name),name=relative(root,target).split(sep).join('/');
      assert(!entry.isSymbolicLink(),'Unexpected link');
      if(entry.isDirectory())await inspect(root,target);
      else{
        assert(entry.isFile(),'Unexpected file type');
        if(root===resolve('publish/home-finances-source'))found.push(name);
        assert(!name.includes('publication-check'),'Private fixture filename leaked');
        assert(!(await readFile(target)).includes(Buffer.from(marker)),'Synthetic private content leaked');
      }
    }
  }
  await inspect(resolve('publish/home-finances-source'));
  assert.deepEqual(found.sort(),[...files].sort(),'Prepared package must exactly match the allowlist');
  await inspect(resolve('dist'));
  const sw=await readFile('dist/sw.js','utf8');
  assert(!sw.includes('publication-check'),'Private fixture entered precache');
  console.log(`Publication guard passed: ${found.length} allowed source files; private public asset rejected; sentinel absent from package, dist and precache.`);
} finally {
  await unlink(`${fixtureDirectory}/directory.personal.json`);
  await rmdir(fixtureDirectory);
}
