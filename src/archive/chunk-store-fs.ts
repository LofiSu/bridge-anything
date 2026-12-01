import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, type Stats } from 'node:fs'
import { dirname } from 'node:path'

/** Sync only an owner-owned directory opened without following links. No permission repair. */
export function syncChunkDirectory(path: string, expected: Stats): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    const current = fstatSync(fd), named = lstatSync(path)
    if (!current.isDirectory() || current.uid !== process.getuid?.() || (current.mode & 0o777) !== 0o700 || current.dev !== expected.dev || current.ino !== expected.ino || named.dev !== current.dev || named.ino !== current.ino) throw new Error('unsafe directory synchronization')
    fsyncSync(fd)
  } finally { closeSync(fd) }
}

/** Fixed private-file policy shared by the two archive stores. */
export function privateArchiveFile(path:string,reject:()=>never,optional=false):Stats|undefined {
 let s:Stats
 try{s=lstatSync(path)}catch(e){if(optional&&(e as NodeJS.ErrnoException).code==='ENOENT')return;throw e}
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o600)reject()
 return s
}
export function sameArchiveInode(a:Stats,b:Stats){return a.dev===b.dev&&a.ino===b.ino}
export function privateArchiveDirectory(path:string,reject:()=>never,create=false):void {
 let created=false;const parent=create?lstatSync(dirname(path)):undefined
 if(create){try{mkdirSync(path,{mode:0o700});created=true}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}}
 const s=lstatSync(path)
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o700)reject()
 if(created){syncChunkDirectory(path,s);syncChunkDirectory(dirname(path),parent!)}
}
export function privateArchiveAncestors(path:string,reject:()=>never):void {
 for(let p=path;;p=dirname(p)){const s=lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())reject();if(dirname(p)===p)break}
}
