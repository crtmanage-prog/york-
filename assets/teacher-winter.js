(function(){
  function decorate(panel,count,lesson){
    if(!panel || panel.querySelector('.winter-wire')) return;
    const bulbs=Array.from({length:count},(_,i)=>{
      const x=24+i*552/(count-1);
      const y=8+12*Math.sin(x*Math.PI/600);
      const color=['#f4d57d','#d7ec60','#e3f3df'][i%3];
      return '<ellipse cx="'+x+'" cy="'+y+'" rx="'+(count===6?5:2.6)+'" ry="2.5" fill="'+color+'"/>';
    }).join('');
    panel.insertAdjacentHTML('afterbegin','<svg class="winter-wire" viewBox="0 0 600 37" preserveAspectRatio="none" aria-hidden="true"><path d="M0 7Q300 32 600 7" stroke="#8ca99a" stroke-opacity=".46" fill="none"/><g class="winter-bulbs">'+bulbs+'</g></svg>');
    if(!lesson) return;
    const snow=document.createElement('div');
    snow.className='winter-lesson-snow';
    snow.setAttribute('aria-hidden','true');
    for(let i=0;i<14;i++){
      const dot=document.createElement('span');
      dot.textContent=i%5===0?'❄':'•';
      dot.style.cssText='--x:'+((i*29+6)%96)+'%;--y:'+((i*21+5)%92)+'%;--size:'+(i%5===0?14:7+i%3)+'px;--duration:'+(8+i%6)+'s;--delay:-'+(i*.91)+'s';
      snow.append(dot);
    }
    panel.append(snow);
  }
  const app=document.getElementById('appScreen');
  const desktop=document.getElementById('ovHero');
  const mobile=document.getElementById('mOv');
  decorate(app.querySelector('.app-sidebar'),6,false);
  function decorateLesson(){
    if(desktop.childElementCount) decorate(desktop,11,true);
    decorate(mobile.querySelector('.mo-glass'),7,true);
  }
  const observer=new MutationObserver(decorateLesson);
  observer.observe(desktop,{childList:true});
  observer.observe(mobile,{childList:true});
  decorateLesson();
const pageSnow=document.createElement('div');
pageSnow.className='winter-page-snow';
pageSnow.setAttribute('aria-hidden','true');
for(let i=0;i<54;i++){
 const dot=document.createElement('i');
 const duration=18+i%12;
 dot.style.cssText='--x:'+((i*37+3)%99)+'%;--y:'+((i*23+7)%98)+'%;--size:'+(3+i%4)+'px;--duration:'+duration+'s;--delay:-'+(duration*((i*41+8)%100)/100)+'s';
 pageSnow.append(dot);
}
document.getElementById('appScreen').prepend(pageSnow);
})();
