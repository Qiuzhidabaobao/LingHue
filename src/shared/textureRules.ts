export type RuleMethod = 'ctm_compact' | 'ctm' | 'horizontal' | 'vertical' | 'random' | 'vanilla';
export type RuleTile = {path:string; weight:number};
export const requiredTiles: Partial<Record<RuleMethod,number>>={ctm_compact:5,ctm:47,horizontal:4,vertical:4};
export interface RuleOutput {path:string; source?:string; text?:string}
export function textureRules(block:string,method:RuleMethod,tiles:RuleTile[]):RuleOutput[] {
  if(!/^[a-z0-9_-]+:[a-z0-9_/-]+$/.test(block) || block.includes('//') || /:\/|\/$/.test(block))throw Error('请输入有效的方块 ID，例如 minecraft:glass');
  const [ns,id]=block.split(':');
  const exact=requiredTiles[method];
  if(exact && tiles.length!==exact)throw Error('此模式需要 '+exact+' 张贴图');
  if(tiles.length<2||tiles.length>128)throw Error('请选择 2 至 128 张贴图');
  const inputs=tiles.map(({path,weight})=>{
    const match=/^assets\/([a-z0-9_-]+)\/textures\/([a-z0-9_/-]+)\.png$/.exec(path);
    if(!match)throw Error('请选择 Java 版项目内的 PNG 贴图');
    if(!Number.isInteger(weight)||weight<1||weight>10000)throw Error('权重必须是 1 至 10000 之间的整数');
    return {id:match[1]+':'+match[2],weight,path};
  });
  const outputs:RuleOutput[]=[];
  const json=(value:unknown)=>JSON.stringify(value,null,2)+'\n';
  if(method==='vanilla'){
    const variants=inputs.map((tile,i)=>{
      const name='block/linghue/'+id+'_'+i;
      outputs.push({path:'assets/'+ns+'/models/'+name+'.json',text:json({parent:'minecraft:block/cube_all',textures:{all:tile.id}})});
      return {model:ns+':'+name,weight:tile.weight};
    });
    outputs.push({path:'assets/'+ns+'/blockstates/'+id+'.json',text:json({variants:{'':variants}})});
  }else{
    const root='assets/minecraft/optifine/ctm/linghue/'+ns+'/'+id+'/';
    inputs.forEach((tile,i)=>outputs.push({path:root+i+'.png',source:tile.path}));
    const lines=['matchBlocks='+block,'method='+method,'tiles=0-'+(inputs.length-1)];
    lines.push(method==='random'?'weights='+inputs.map(t=>t.weight).join(' '):'connect=block');
    outputs.push({path:root+'material.properties',text:lines.join('\n')+'\n'});
  }
  return outputs;
}
