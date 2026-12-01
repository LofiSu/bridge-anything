/** Bounded UTF16 KMP. Indices are JavaScript code units, including lone surrogates. */
export function prefixTable(needle:string):Uint16Array {
 const table=new Uint16Array(needle.length)
 for(let i=1,matched=0;i<needle.length;i++){while(matched&&needle.charCodeAt(i)!==needle.charCodeAt(matched))matched=table[matched-1]!;if(needle.charCodeAt(i)===needle.charCodeAt(matched))matched++;table[i]=matched}
 return table
}
export function matchRange(needle:string,table:Uint16Array,content:string,matched:number):{used:number;matched:number;hit:boolean}{
 for(let i=0;i<content.length;i++){
  const unit=content.charCodeAt(i)
  while(matched&&unit!==needle.charCodeAt(matched))matched=table[matched-1]!
  if(unit===needle.charCodeAt(matched))matched++
  if(matched===needle.length)return {used:i+1,matched,hit:true}
 }
 return {used:content.length,matched,hit:false}
}
