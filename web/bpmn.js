// Keep notation independent of process-boundary roles and data transformations.
const diamond = '<path d="m16 2 14 14-14 14L2 16z"/>';
const event = '<circle cx="16" cy="16" r="13"/>';
const intermediate = event + '<circle cx="16" cy="16" r="10.5"/>';
const task = '<rect x="2" y="6" width="28" height="20" rx="4"/>';

export const notation = [
  { id: 'task', name: 'Задача', group: 'Действия', glyph: task },
  {
    id: 'subprocess',
    name: 'Подпроцесс',
    group: 'Действия',
    glyph: task + '<rect x="12" y="17" width="8" height="8" rx="1"/><path d="M16 19v4m-2-2h4"/>',
  },
  { id: 'start', name: 'Начальное событие', group: 'События', glyph: event },
  { id: 'intermediate', name: 'Промежуточное событие', group: 'События', glyph: intermediate },
  {
    id: 'end',
    name: 'Конечное событие',
    group: 'События',
    glyph: '<circle cx="16" cy="16" r="12" stroke-width="3.4"/>',
  },
  {
    id: 'message',
    name: 'Сообщение',
    group: 'События',
    glyph: intermediate + '<path d="M9 12h14v9H9z m0 0 7 5 7-5"/>',
  },
  {
    id: 'timer',
    name: 'Таймер',
    group: 'События',
    glyph: intermediate + '<path d="M16 9v7l5 3m-5-12v1m9 8h-1m-8 9v-1m-9-8h1"/>',
  },
  {
    id: 'exclusive',
    name: 'Исключающий шлюз',
    group: 'Шлюзы',
    glyph: diamond + '<path d="m12 12 8 8m0-8-8 8" stroke-width="2.5"/>',
  },
  {
    id: 'parallel',
    name: 'Параллельный шлюз',
    group: 'Шлюзы',
    glyph: diamond + '<path d="M16 10v12m-6-6h12" stroke-width="2.5"/>',
  },
  {
    id: 'inclusive',
    name: 'Включающий шлюз',
    group: 'Шлюзы',
    glyph: diamond + '<circle cx="16" cy="16" r="5.7" stroke-width="2"/>',
  },
  {
    id: 'eventBased',
    name: 'Событийный шлюз',
    group: 'Шлюзы',
    glyph:
      diamond +
      '<circle cx="16" cy="16" r="7.6"/><circle cx="16" cy="16" r="5.8"/><path d="m16 12 4 3-1.5 4h-5L12 15z"/>',
  },
  {
    id: 'ellipse',
    name: 'Овал',
    group: 'Другие фигуры',
    glyph: '<ellipse cx="16" cy="16" rx="14" ry="9"/>',
  },
];

export const notationById = new Map(notation.map((item) => [item.id, item]));

function symbol(item) {
  return `<svg viewBox="0 0 32 32" width="29" height="29" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${item.glyph}</svg>`;
}

export function paletteMarkup(current, allowCard = false) {
  const items = allowCard
    ? [
        ...notation,
        {
          id: 'card',
          name: 'Карточка данных',
          group: 'Другие фигуры',
          glyph:
            '<rect x="2" y="4" width="28" height="24" rx="3"/><path d="M2 13h28m-23 6h13m-13 4h8"/>',
        },
      ]
    : notation;
  const groups = [...new Set(items.map((item) => item.group))];
  return groups
    .map(
      (group) =>
        `<section class="palette-group"><h3>${group}</h3><div class="palette-choices">${items
          .filter((item) => item.group === group)
          .map(
            (item) =>
              `<button type="button" data-bpmn-type="${item.id}" class="palette-choice" aria-pressed="${current === item.id}">${symbol(item)}<span>${item.name}</span></button>`,
          )
          .join('')}</div></section>`,
    )
    .join('');
}
