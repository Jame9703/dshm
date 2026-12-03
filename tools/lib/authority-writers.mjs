import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { addWorkspaceProofWriter, workspaceV11Sha256 } from './workspace-proof-writer.mjs';
import { addWorkspaceMkdirReuse, workspaceBeforeMkdirReuseSha256 } from './workspace-mkdir-reuse.mjs';

const modules = {
  workspace: { package: 'dsh-storage-json', sha256: '39e6857f984570267a96fc52c08c04e520b15c322336f6f95838554f6ce16dec' },
  sessions: { package: 'dsh-session-persistence-jsonl', sha256: '88db96d742388a584632ef3972150b066bf4c174df6f3cb217f7aecf59a9ae74' },
};
const sha256 = value => createHash('sha256').update(value).digest('hex');
const helper = readFileSync(new URL('./authority-writer-lease.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function replaceOne(source, oldText, newText) {
  assert.equal(source.split(oldText).length, 2, `unexpected anchor ${oldText.slice(0, 110)}`);
  return source.replace(oldText, () => newText);
}

function guardWrites(source, first, next, indent, path, operation, markAtEntry = false, inherited = '') {
  const start = source.indexOf(first);
  const end = source.indexOf(next, start);
  assert.ok(start >= 0 && end > start && source.indexOf(first, start + 1) === -1);
  const wrapped = source.slice(start, end).split('\n').map(line => line ? '\t' + line : '').join('\n');
  return source.slice(0, start) +
    `${indent}return dshmWithAuthorityWriter("sessions", ${path}, "${operation}", async (beforeAuthorityWrite) => {\n` +
    (markAtEntry ? `${indent}\tbeforeAuthorityWrite();\n` : '') +
    wrapped + `${indent}}${inherited ? `, ${inherited}` : ''});\n` + source.slice(end);
}

function transformWriter(kind, source) {
  assert.equal(sha256(source), modules[kind]?.sha256, `unexpected stock B71 ${kind} writer`);
  let candidate = source;
  let code = helper;
  if (kind === 'workspace') {
    candidate = replaceOne(candidate, 'async function writeAtomic(path, data) {',
      'async function writeAtomic(path, data, beforeAuthorityWrite) {');
    candidate = replaceOne(candidate, '\t\tawait rename(tmp, path);',
      '\t\tbeforeAuthorityWrite?.();\n\t\tawait rename(tmp, path);');
    candidate = replaceOne(candidate,
      '\t\tconst write = writeAtomic(this.path, serialize(this.descriptor.name, this.state));',
      '\t\tconst data = serialize(this.descriptor.name, this.state);\n' +
      '\t\tconst write = this.descriptor.name === "workspace"\n' +
      '\t\t\t? dshmWithAuthorityWriter("workspace", this.path, "publish", (mark) => writeAtomic(this.path, data, mark))\n' +
      '\t\t\t: writeAtomic(this.path, data);');
  } else {
    code += `
async function dshmWin32AuthorityPublish(beforeAuthorityWrite, publish) {
  try {
    await publish();
  } catch (error) {
    if (error?.code !== "EEXIST") beforeAuthorityWrite?.();
    throw error;
  }
  beforeAuthorityWrite?.();
}
`;
    candidate = replaceOne(candidate, 'async function dshmPublishExclusive(fsImpl, from, to) {',
      'async function dshmPublishExclusive(fsImpl, from, to, beforeAuthorityWrite) {');
    candidate = replaceOne(candidate, '\tawait renameFn(from, to);',
      '\tbeforeAuthorityWrite?.();\n\tawait renameFn(from, to);');
    const materialize = '\t\tif (process.platform === "win32") await this.materializeWin32(project, dir, finalPath, meta.id, content);\n' +
      '\t\telse await this.materializePosix(project, dir, finalPath, meta.id, content);';
    candidate = replaceOne(candidate, materialize,
      '\t\tawait dshmWithAuthorityWriter("sessions", this.root, "materialize", (mark) => process.platform === "win32"\n' +
      '\t\t\t? this.materializeWin32(project, dir, finalPath, meta.id, content, mark)\n' +
      '\t\t\t: this.materializePosix(project, dir, finalPath, meta.id, content, mark), inheritedMark);');
    for (const method of ['materializePosix', 'materializeWin32']) {
      candidate = replaceOne(candidate, `async ${method}(project, dir, finalPath, id, content) {`,
        `async ${method}(project, dir, finalPath, id, content, beforeAuthorityWrite) {`);
    }
    candidate = replaceOne(candidate, 'await dshmPublishExclusive({ access, rename }, tmp, finalPath);',
      'await dshmPublishExclusive({ access, rename }, tmp, finalPath, beforeAuthorityWrite);');
    candidate = replaceOne(candidate, 'await publishNewFileWin32(tmp, finalPath);',
      'await dshmWin32AuthorityPublish(beforeAuthorityWrite, () => publishNewFileWin32(tmp, finalPath));');
    candidate = guardWrites(candidate, '\t\tconst handle = await open(path, "a");\n',
      '\t}\n\tasync rollbackAppend(path, size)', '\t\t', 'this.root', 'append', true, 'inheritedMark');
    candidate = guardWrites(candidate, '\t\tawait truncate(path, offset);\n',
      '\t}\n\t/**', '\t\t', 'this.root', 'truncate-tail', true, 'inheritedMark');

    // A torn frame might contain complete recoverable events. Keep the old
    // truncation and their replay under one writer lease so a direct reader
    // cannot observe the shorter, valid intermediate prefix.
    const recovery = [
      '\t\tif (this.state.tornTruncateTo !== void 0) {',
      '\t\t\tawait this.storage.truncateTornTail(this.header, this.state.tornTruncateTo);',
      '\t\t\tthis.state.tornTruncateTo = void 0;',
      '\t\t}',
      '\t\tif (this.state.recoveredTail !== void 0) {',
      '\t\t\tif (this.state.recoveredTail.length > 0) await this.storage.persistBatch(this.header, this.state.recoveredTail, this.state.materialized, this.state.inheritedEventCount);',
      '\t\t\tthis.state.recoveredTail = void 0;',
      '\t\t}',
    ].join('\n');
    candidate = replaceOne(candidate, recovery, [
      '\t\tconst recovered = (this.state.recoveredTail?.length ?? 0) > 0;',
      '\t\tif (this.state.tornTruncateTo !== void 0 && recovered) {',
      '\t\t\tawait this.storage.withTailRecoveryAuthority((mark) => this.recoverPendingTail(mark));',
      '\t\t} else if (this.state.tornTruncateTo !== void 0 || recovered) {',
      '\t\t\tawait this.recoverPendingTail();',
      '\t\t} else this.state.recoveredTail = void 0;',
    ].join('\n'));
    const recoveryHelper = recovery
      .replace('this.state.tornTruncateTo);', 'this.state.tornTruncateTo, inheritedMark);')
      .replace('this.state.inheritedEventCount);', 'this.state.inheritedEventCount, inheritedMark);');
    const recoveryMethodAnchor = '\tasync ensureLease() {';
    candidate = replaceOne(candidate, recoveryMethodAnchor,
      `\tasync recoverPendingTail(inheritedMark) {\n${recoveryHelper}\n\t}\n${recoveryMethodAnchor}`);
    for (const signature of [
      'persistBatch(header, events, isMaterialized, inheritedEventCount)',
      'materialize(meta, inheritedEventCount, events)',
      'appendLines(meta, events)',
      'truncateTornTail(header, truncateTo)',
      'repair(meta, offset)',
    ]) {
      candidate = replaceOne(candidate, `async ${signature} {`, `async ${signature.slice(0, -1)}, inheritedMark) {`);
    }
    for (const target of ['this.appendLines(header, events)', 'this.materialize(header, inheritedEventCount, events)',
      'this.repair(header, truncateTo)']) {
      candidate = replaceOne(candidate, `await ${target};`, `await ${target.slice(0, -1)}, inheritedMark);`);
    }
    candidate = replaceOne(candidate, '\tasync truncateTornTail(header, truncateTo, inheritedMark) {',
      '\twithTailRecoveryAuthority(write) {\n' +
      '\t\treturn dshmWithAuthorityWriter("sessions", this.root, "recover-tail", write);\n' +
      '\t}\n\tasync truncateTornTail(header, truncateTo, inheritedMark) {');
    candidate = replaceOne(candidate,
      '\t\t\tprepared = await prepareJsonlMigration({\n\t\t\t\tsourcePath: selected.sourcePath,',
      '\t\t\tprepared = await prepareJsonlMigration({\n\t\t\t\tauthorityRoot: this.root,\n\t\t\t\tsourcePath: selected.sourcePath,');
    candidate = guardWrites(candidate,
      '\tlet staged = await writeSyncedTemp(currentPath, suffix, compression, artifact, options.format, void 0, internals);\n',
      '}\nasync function prepareMigration(options, internals)', '\t', 'options.authorityRoot', 'migration');
    candidate = replaceOne(candidate, 'async function publishCurrentExclusive(staged, currentPath, internals) {',
      'async function publishCurrentExclusive(staged, currentPath, internals, beforeAuthorityWrite) {');
    candidate = replaceOne(candidate, 'await internals.publishNewWin32(staged, currentPath);',
      'await dshmWin32AuthorityPublish(beforeAuthorityWrite, () => internals.publishNewWin32(staged, currentPath));');
    candidate = replaceOne(candidate, 'await dshmPublishExclusive(internals.fs, staged, currentPath);',
      'await dshmPublishExclusive(internals.fs, staged, currentPath, beforeAuthorityWrite);');
    candidate = replaceOne(candidate, 'await publishCurrentExclusive(staged.path, currentPath, internals);',
      'await publishCurrentExclusive(staged.path, currentPath, internals, beforeAuthorityWrite);');
  }
  const boundary = candidate.indexOf('//#region');
  assert.ok(boundary > 0);
  return candidate.slice(0, boundary) + code + '\n' + candidate.slice(boundary);
}

const v3Sha256 = '64d678d9c7a89f15b585eaa8459203b4932bebfbd3c2a2f623627bd1467b6cb0';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const atomicTail = readFileSync(new URL('./authority-atomic-tail.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function replaceAtomicAnchor(source, anchor, value) {
  assert.equal(source.split(anchor).length, 2, `stale V3 anchor ${anchor.slice(0, 100)}`);
  return source.replace(anchor, () => value);
}

function transformAtomicTail(v3) {
  assert.equal(digest(v3), v3Sha256);
  let source = String(v3);
  const recover = '\t\tif (this.state.tornTruncateTo !== void 0 && recovered) {\n' +
    '\t\t\tawait this.storage.withTailRecoveryAuthority((mark) => this.recoverPendingTail(mark));';
  source = replaceAtomicAnchor(source, recover, `\t\tif (this.state.recoveryDirectoryPending === true) {
\t\t\tawait this.storage.syncRecoveredTailDirectory(this.header);
\t\t\tthis.state.recoveryDirectoryPending = false;
\t\t}
\t\tif (this.state.tornTruncateTo !== void 0 && recovered) {
\t\t\tif (process.platform === "win32") await this.storage.withTailRecoveryAuthority((mark) => this.recoverPendingTail(mark));
\t\t\telse await this.recoverPendingTailAtomically();`);
  const handleAnchor = '\tasync recoverPendingTail(inheritedMark) {';
  source = replaceAtomicAnchor(source, handleAnchor, `\tasync recoverPendingTailAtomically() {
\t\tawait this.storage.publishRecoveredTail(this.header, this.state.tornTruncateTo, this.state.recoveredTail,
\t\t\tthis.state.recoverySourceRevision, () => {
\t\t\t\tthis.state.recoveryDirectoryPending = true;
\t\t\t\tthis.state.recoverySourceRevision = void 0;
\t\t\t\tthis.state.tornTruncateTo = void 0;
\t\t\t\tthis.state.recoveredTail = void 0;
\t\t\t\tthis.state.primed = void 0;
\t\t\t});
\t\tthis.state.recoveryDirectoryPending = false;
\t}
${handleAnchor}`);
  const revision = '\t\t\t\trecoveredTail: stored.recoveredTail,\n\t\t\t\tinheritedEventCount: stored.inheritedEventCount,\n\t\t\t\tprimed: stored';
  source = replaceAtomicAnchor(source, revision, revision.replace('inheritedEventCount: stored.inheritedEventCount,',
    'inheritedEventCount: stored.inheritedEventCount,\n\t\t\t\trecoverySourceRevision: stored.revision,'));
  const backendAnchor = '\twithTailRecoveryAuthority(write) {';
  source = replaceAtomicAnchor(source, backendAnchor, `\tasync publishRecoveredTail(header, prefixLength, events, revision, installed) {
\t\tif (this.compression !== "zstd") throw new Error("atomic tail replay requires zstd session persistence");
\t\tconst tail = await this.encodeEventBatch(events);
\t\tconst path = logPath(this.root, header.cwd, header.id, this.compression);
\t\tthis.coldLogMemo.delete(header.id);
\t\tawait this.withTailRecoveryAuthority((mark) => dshmPublishRecoveredTail(path, prefixLength, tail, revision,
\t\t\tmark, installed, (directory) => this.syncDirPosix(directory)));
\t}
\tasync syncRecoveredTailDirectory(header) {
\t\tconst directory = dirname(logPath(this.root, header.cwd, header.id, this.compression));
\t\tawait this.withTailRecoveryAuthority((mark) => {
\t\t\tmark();
\t\t\treturn this.syncDirPosix(directory);
\t\t});
\t}
${backendAnchor}`);
  const declarations = '//#region lib/types/win32.js';
  return replaceAtomicAnchor(source, declarations, atomicTail + '\n' + declarations);
}

const authorityPayloads = {
  workspace: '5bc05342db5d21dace5f7fb06c0f82826eaa2c6bce03c97772eb3e0a60156806',
  sessions: 'f2257119d8419ed25f44a3212896679b8146e47b940891db638150698cf873c9',
};

function readMember(file, member) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) throw new Error('expected a regular staged file');
    return { data: readFileSync(file), stat };
  } catch (cause) {
    throw new Error(`Authority writer V11 cannot read ${member}: ${cause.message}`, { cause });
  }
}

function planAuthorityMembers(stage) {
  return Object.entries(modules).map(([kind, info]) => {
    const member = `node_modules/@deepseek-ai/${info.package}/lib/index.js`;
    const file = join(stage, member);
    const { data, stat } = readMember(file, member);
    const before = sha256(data);
    const expected = authorityPayloads[kind];
    if (before === expected) return { kind, member, file, before, expected, bytes: data.length };
    const isV11Workspace = kind === 'workspace' && before === workspaceV11Sha256;
    const isFinalWorkspaceBeforeReuse = kind === 'workspace' && before === workspaceBeforeMkdirReuseSha256;
    if (before !== info.sha256 && !isV11Workspace && !isFinalWorkspaceBeforeReuse) {
      const intermediate = kind === 'workspace' ? `, V11 ${workspaceV11Sha256}, previous payload ${workspaceBeforeMkdirReuseSha256}` : '';
      throw new Error(`Authority writer V11 input mismatch at ${member}. Found SHA-256 ${before}. ` +
        `Expected the B71 post-OHOS SHA-256 ${info.sha256}${intermediate} or finalized payload ${expected}.`);
    }
    let output;
    try {
      const input = data.toString('utf8');
      if (kind === 'workspace') {
        const writer = isFinalWorkspaceBeforeReuse ? input :
          addWorkspaceProofWriter(isV11Workspace ? input : transformWriter(kind, input));
        output = Buffer.from(addWorkspaceMkdirReuse(writer));
      } else {
        output = Buffer.from(transformAtomicTail(transformWriter(kind, input)));
      }
    } catch (cause) {
      throw new Error(`Authority writer V11 failed to transform ${member}: ${cause.message}`, { cause });
    }
    const generated = sha256(output);
    if (generated !== expected) {
      throw new Error(`Authority writer V11 generated a different payload for ${member}. ` +
        `Expected SHA-256 ${expected}, found ${generated}.`);
    }
    return { kind, member, file, before, expected, stat, data, output, bytes: output.length };
  });
}

function checkMemberHash(edit, expected, operation) {
  const observed = sha256(readMember(edit.file, edit.member).data);
  if (observed !== expected) {
    throw new Error(`Authority writer V11 ${operation} found a changed ${edit.member}. ` +
      `Expected SHA-256 ${expected}, found ${observed}.`);
  }
}

function writeStagedMember(file, bytes, mode) {
  writeFileSync(file, bytes, { flag: 'wx', mode });
  chmodSync(file, mode);
}

function restoreMembers(edits) {
  const errors = [];
  for (const edit of [...edits].reverse()) {
    if (!edit.publicationAttempted) continue;
    try {
      const observed = sha256(readMember(edit.file, edit.member).data);
      if (observed === edit.before) continue;
      if (observed !== edit.expected) throw new Error(`staged member changed to SHA-256 ${observed}`);
      renameSync(edit.backup, edit.file);
      edit.backup = undefined;
      checkMemberHash(edit, edit.before, 'rollback readback');
    } catch (cause) {
      edit.keepBackup = edit.backup !== undefined;
      const backup = edit.keepBackup ? ` Check staged backup ${edit.backup}.` : '';
      errors.push(new Error(`Authority writer V11 could not verify rollback of ${edit.member}: ${cause.message}.${backup}`, { cause }));
    }
  }
  return errors;
}

function removeStaging(directory, edits) {
  const failures = [];
  for (const edit of edits) {
    const paths = edit.keepBackup ? [edit.replacement] : [edit.backup, edit.replacement];
    for (const file of paths) {
      if (!file) continue;
      try { unlinkSync(file); } catch (cause) { if (cause.code !== 'ENOENT') failures.push(cause); }
    }
  }
  if (failures.length === 0 && !edits.some(edit => edit.keepBackup)) {
    try { rmdirSync(directory); } catch (cause) { failures.push(cause); }
  }
  return failures;
}

/** Apply the verified two-member V11 overlay after the ordinary OHOS patches. */
export function patchAuthorityWriters(stage, log = () => {}) {
  const root = resolve(stage);
  const plan = planAuthorityMembers(root);
  const edits = plan.filter(member => member.output !== undefined);
  if (edits.length > 0) {
    // Keep staged files out of the archive source even if packaging is interrupted.
    const directory = mkdtempSync(join(dirname(root), '.dshm-authority-writers-'));
    let failure;
    const errors = [];
    try {
      const device = lstatSync(directory).dev;
      for (const edit of edits) {
        if (edit.stat.dev !== device) throw new Error(`Authority writer V11 staging crosses volumes for ${edit.member}`);
        edit.backup = join(directory, `${edit.kind}.original`);
        edit.replacement = join(directory, `${edit.kind}.v11`);
        const mode = edit.stat.mode & 0o777;
        writeStagedMember(edit.backup, edit.data, mode);
        writeStagedMember(edit.replacement, edit.output, mode);
      }
      for (const edit of plan) checkMemberHash(edit, edit.before, 'preflight');
      for (const edit of edits) {
        edit.publicationAttempted = true;
        renameSync(edit.replacement, edit.file);
      }
      for (const edit of plan) checkMemberHash(edit, edit.expected, 'readback');
    } catch (cause) {
      failure = new Error(`Authority writer V11 could not publish the pair: ${cause.message}`, { cause });
      errors.push(...restoreMembers(edits));
    }
    errors.push(...removeStaging(directory, edits));
    if (errors.length > 0) {
      throw new AggregateError(failure ? [failure, ...errors] : errors,
        `Authority writer V11 staging or rollback failed at ${directory}`);
    }
    if (failure) throw failure;
  }
  log(`[pack-core]   authority writer V11: ${edits.length} replaced, ${plan.length - edits.length} already verified`);
  const record = ({ bytes, expected }) => ({ bytes, sha256: expected });
  return {
    workspaceWriter: record(plan.find(edit => edit.kind === 'workspace')),
    sessionWriter: record(plan.find(edit => edit.kind === 'sessions')),
  };
}
