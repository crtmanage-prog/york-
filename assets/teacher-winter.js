(function(){
  function decorate(panel,count,lesson){
    if(!panel || panel.querySelector('.winter-wire')) return;
    const colors=['#fff5c5','#d7ef36','#fffadf'];
    function garland(vertical){
      const length=vertical?370:600;
      const bulbs=vertical?12:Math.max(count,lesson?20:9);
      const points=Array.from({length:bulbs},(_,i)=>{
        const along=length*i/(bulbs-1);
        const wave=12+8*Math.sin(i*1.3)+3*Math.cos(i*.62);
        return vertical?[23-wave*.55,along]:[along,wave];
      });
      const path=points.map(([x,y],i)=>{
        if(!i)return 'M'+x+' '+y;
        const [px,py]=points[i-1];
        return vertical?'Q'+px+' '+((py+y)/2)+' '+x+' '+y:'Q'+((px+x)/2)+' '+py+' '+x+' '+y;
      }).join(' ');
      const lights=points.slice(1,-1).map(([x,y],i)=>{
        const color=colors[i%colors.length];
        return '<circle cx="'+x+'" cy="'+y+'" r="2" fill="'+color+'" style="filter:drop-shadow(0 0 2px '+color+') drop-shadow(0 0 4px '+color+')"/>';
      }).join('');
      return '<svg class="winter-wire'+(vertical?' winter-wire-side':'')+'" viewBox="'+(vertical?'0 0 26 370':'0 0 600 30')+'" preserveAspectRatio="none" aria-hidden="true"><path d="'+path+'" stroke="#baa962" stroke-width=".75" stroke-opacity=".7" fill="none"/><g class="winter-bulbs">'+lights+'</g></svg>';
    }
    panel.insertAdjacentHTML('afterbegin',garland(false)+(lesson?'':garland(true)));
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
