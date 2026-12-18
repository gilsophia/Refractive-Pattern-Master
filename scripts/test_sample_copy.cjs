// node scripts/test_sample_copy.cjs
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname,'refraction_core.jsx'),'utf8');
function test(count, domWorks, actionWorks=true, cancelled=false) {
    const calls=[], dest={id:702,layers:[{name:'empty'}]},src={id:701};
    const expected={name:'art'};
    const layer={id:44,duplicate(to,where){
        assert.equal(to,dest); assert.equal(where,'top'); calls.push('DOM');
        if(cancelled)throw Object.assign(Error('cancel'),{number:8007});
        if(domWorks)to.layers.unshift(expected);
        // The Photoshop DOM may return a blank layer without inserting a copy.
        return to.layers[0];
    }};
    const ctx={charIDToTypeID:x=>x,stringIDToTypeID:x=>x,ElementPlacement:{PLACEATBEGINNING:'top'},
        app:{activeDocument:src},
        ActionReference:function(){
            this.putIdentifier=(type,id)=>{this.type=type;this.id=id;};
            this.putProperty=this.putEnumerated=()=>{};
        },
        ActionDescriptor:function(){this.putReference=this.putInteger=(k,v)=>{this[k]=v;};},
        executeActionGet:()=>({getList:()=>{if(count==null)throw Error('unsupported');return {count};}}),
        DialogModes:{NO:0},
        executeAction(op,desc){
            assert.equal(op,'Dplc');assert.equal(ctx.app.activeDocument,src);
            assert.equal(desc.null.id,44);assert.equal(desc['T   '].id,dest.id);
            calls.push('ID');
            if(actionWorks)dest.layers.unshift(expected);
        }};
    vm.runInNewContext(source,ctx);
    const copy=()=>ctx.ZG.__selftest.copySampleLayer(src,layer,dest);
    if(cancelled)assert.throws(copy,/cancel/);
    else if(!actionWorks)assert.throws(copy,/未能单独复制/);
    else assert.equal(copy(),expected);
    return calls;
}
assert.deepEqual(test(0,false),['ID']);
assert.deepEqual(test(2,false),['ID']);
assert.deepEqual(test(1,true),['DOM']);
assert.deepEqual(test(null,false),['DOM','ID']);
assert.deepEqual(test(1,false,false),['DOM','ID']);
assert.deepEqual(test(1,false,true,true),['DOM']);
console.log('PASS layer sampling with no selection, multi-selection, DOM, silent no-op, failed copy and cancellation.');
