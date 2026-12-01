import type { DatabaseSync } from 'node:sqlite'
import { fail, integer, rowBudget } from './catalog-types.ts'
export type Row=Record<string,unknown>
export function statement(db:DatabaseSync,sql:string){const s=db.prepare(sql);s.setReadBigInts(true);return s}
/** Every selected stored cell is type/size gated in SQL, before StatementSync can
 * materialize it. SQLite affinity alone does not constrain INTEGER/TEXT cells. */
export function columns(text:readonly string[],numeric:readonly string[],nullable:readonly string[]=[]):string {
 const nulls=new Set(nullable)
 const types=[...text.map(k=>`(typeof(${k})='text'${nulls.has(k)?` OR ${k} IS NULL`:''})`),...numeric.map(k=>`((typeof(${k})='integer' AND ${k} BETWEEN 0 AND 9007199254740991)${nulls.has(k)?` OR ${k} IS NULL`:''})`)].join(' AND ')||'1'
 const size=text.map(k=>`coalesce(length(CAST(${k} AS BLOB)),0)`).join('+')||'0'
 const valid=`(${types}) AND (${size})<65536`
 return [...numeric,...text].map(k=>`CASE WHEN ${valid} THEN ${k} ELSE NULL END AS ${k}`).concat(`CASE WHEN ${valid} THEN (${size}) ELSE 65536 END AS _bytes`,`CASE WHEN ${valid} THEN 1 ELSE 0 END AS _valid`).join(',')
}
export function validRow(row:Row){if(integer(row._valid)!==1||integer(row._bytes)>=65536)fail('unsafe_store')}
export function safeRow(row:Row){validRow(row);rowBudget(row)}
