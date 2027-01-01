import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function requireValid(value) { if (!value) throw Error('Unsupported remote operation'); }
const oid = /^[0-9a-f]{40}$/;
const sshOptions = ['-o','BatchMode=yes','-o','ForwardAgent=no','-o','StrictHostKeyChecking=yes'];

// Explicit trusted SSH target only. Nothing installed on the target, no token
// forwarding. Compare the expected parent and staged tree at both boundaries.
export async function remoteGit(args, message, sign, self) {
  const [target, path, action, expected, tree] = args;
  requireValid(/^[a-zA-Z0-9_][a-zA-Z0-9_@.-]+$/.test(target) && /^\/[a-zA-Z0-9_./-]+$/.test(path));
  requireValid(oid.test(expected) && ['commit','push','fetch'].includes(action));
  const ssh = (command, input) => execFileSync('ssh', [...sshOptions,'--',target,`cd ${path} && ${command}`], {
    input, encoding:'utf8', timeout:60000, stdio:['pipe','pipe','inherit'],
  }).trim();
  const ref = ssh('git symbolic-ref HEAD');
  requireValid(/^refs\/heads\/[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(ref));
  const branch = ref.slice('refs/heads/'.length);
  execFileSync('git',['check-ref-format',ref]);
  requireValid(ssh('git rev-parse HEAD') === expected);
  requireValid(args.length === 5);
  if (action === 'commit') {
    requireValid(args.length === 5 && oid.test(tree) && message.trim() && !message.includes('\0'));
    const validate = `test "$(git symbolic-ref HEAD)" = ${ref} && test "$(git write-tree)" = ${tree} && test ! -e "$(git rev-parse --git-path MERGE_HEAD)"`;
    ssh(validate);
    const ident = `${process.env.GIT_USER_NAME || 'Monika'} <${process.env.GIT_USER_EMAIL || 'monika@neosynth.net'}> ${Math.floor(Date.now()/1000)} +0000`;
    const header = `tree ${tree}\nparent ${expected}\nauthor ${ident}\ncommitter ${ident}\n`;
    const body = `\n${message.trimEnd()}\n`;
    const { signature } = await sign(Buffer.from(header+body).toString('base64'));
    const raw = `${header}gpgsig ${signature.trimEnd().replaceAll('\n','\n ')}\n${body}`;
    const local = execFileSync('git',['hash-object','-t','commit','--stdin'],{input:raw,encoding:'utf8'}).trim();
    requireValid(oid.test(local) && ssh('git hash-object -t commit -w --stdin',raw) === local);
    ssh(`${validate} && git update-ref -m managed-commit ${ref} ${local} ${expected}`);
    console.log(local);
    return;
  }
  // Caller supplies the expected upstream too: a checkout cannot silently
  // choose the provider/repository to which the broker publishes its objects.
  const origin = args[4];
  requireValid(args.length === 5 && /^(git@[\w.-]+:|https:\/\/[\w.-]+\/)[\w.-]+\/[\w.-]+$/.test(origin));
  requireValid(ssh('git remote get-url origin') === origin);
  const dir = mkdtempSync(join(tmpdir(),'managed-git-'));
  const env = { ...process.env, GIT_SSH_COMMAND:`ssh ${sshOptions.join(' ')}` };
  const git = (...argv) => execFileSync('git',argv,{cwd:dir,env,encoding:'utf8',stdio:['ignore','pipe','inherit']}).trim();
  try {
    git('init','--bare','-q');
    git('remote','add','origin',origin);
    const source = `${target}:${path}`;
    if (action === 'push') {
      git('fetch','--no-tags',source,`${ref}:refs/heads/staged`);
      requireValid(git('rev-parse','refs/heads/staged') === expected);
      git('symbolic-ref','HEAD','refs/heads/staged');
    }
    execFileSync(process.execPath,[self,action,branch],{cwd:dir,env,stdio:'inherit'});
    if (action === 'fetch') {
      const tracking = `refs/remotes/origin/${branch}`;
      git('push',source,`${tracking}:${tracking}`);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
