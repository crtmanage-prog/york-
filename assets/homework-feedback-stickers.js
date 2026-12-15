(function(){
  'use strict';
  const items = Object.freeze([
    ['fire','🔥','Огонь'],['clap','👏','Браво'],['party','🎉','Поздравляю'],
    ['hundred','💯','На все сто'],['star','🌟','Отличная работа'],['strong','💪','Так держать'],
    ['brain','🧠','Отличная мысль'],['target','🎯','Точно'],['rocket','🚀','Прогресс'],
    ['check','✅','Верно'],['heart','❤️','С любовью'],['eyes','👀','Обрати внимание']
  ].map(([id,emoji,label]) => Object.freeze({id,emoji,label})));
  function html(id){
    const item = items.find(item => item.id === id);
    if (!item) return '';
    return '<span class="hw-feedback-sticker" data-hw-sticker="'+item.id+'" contenteditable="false" role="img" aria-label="'+item.label+'" title="'+item.label+'" tabindex="0">'+item.emoji+'</span>';
  }
  window.YorkHomeworkStickers = Object.freeze({items,html});
})();
