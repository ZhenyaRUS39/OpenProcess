export const palette = ['#5465d9', '#9465c7', '#bf8530', '#378e81', '#588ab2', '#bf6781', '#768395'];

export function uid(prefix) {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return prefix + '-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function blankProcess(name) {
  return { id: uid('process'), name, nodes: [], edges: [], sections: [], notes: [] };
}

export function newNode(name, x, y, kind = 'step') {
  return {
    id: uid('node'),
    name,
    kind,
    x,
    y,
    color: palette[0],
    shape: 'rect',
    inputs: [],
    outputs: [],
    transformation: '',
    section: '',
  };
}

export function newEdge(from, to, data, fromPort, toPort) {
  return {
    id: uid('edge'),
    from,
    to,
    data,
    color: '#748299',
    width: 2,
    style: 'orthogonal',
    fromPort: fromPort || { side: 'right', t: 0.5 },
    toPort: toPort || { side: 'left', t: 0.5 },
  };
}

export function demo() {
  const datasets = [
    ['raw', 'Заявка клиента', 0],
    ['order', 'Карточка заказа', 1],
    ['items', 'Позиции заказа', 4],
    ['total', 'Сумма заказа', 2],
    ['stock', 'Резерв товара', 3],
    ['result', 'Заказ к отгрузке', 5],
  ].map(([id, name, c]) => ({ id, name, color: palette[c] }));
  function block(id, name, kind, x, y, c, inputs, outputs, transformation, section = '') {
    return {
      ...newNode(name, x, y, kind),
      id,
      color: palette[c],
      inputs,
      outputs,
      transformation,
      section,
    };
  }
  const order = { ...blankProcess('Обработка заказа'), id: 'orders' };
  order.sections.push({ id: 'verification', name: 'Расчёт и резервирование', color: '#9b8de0' });
  order.nodes.push(
    block(
      'intake',
      'Приём заявки',
      'input',
      40,
      215,
      0,
      [],
      ['raw'],
      'Сохраняет исходную заявку из формы клиента.',
    ),
    block(
      'normalize',
      'Регистрация заказа',
      'step',
      370,
      215,
      1,
      ['raw'],
      ['order', 'items'],
      'Присваивает номер заказа, выделяет реквизиты клиента и строки товаров.',
    ),
    block(
      'price',
      'Расчёт стоимости',
      'step',
      710,
      68,
      2,
      ['order'],
      ['total'],
      'Применяет тариф и скидку клиента, рассчитывает итоговую сумму.',
      'verification',
    ),
    block(
      'stock-check',
      'Резервирование',
      'step',
      710,
      360,
      3,
      ['items'],
      ['stock'],
      'Проверяет остатки по каждой позиции и фиксирует складской резерв.',
      'verification',
    ),
    block(
      'approve',
      'Подтверждение',
      'output',
      1060,
      215,
      5,
      ['total', 'stock'],
      ['result'],
      'Объединяет сумму и резерв в подтверждённый заказ для отгрузки.',
    ),
  );
  function link(a, b, d, t = 0.5, u = 0.5) {
    return newEdge(a, b, [d], { side: 'right', t }, { side: 'left', t: u });
  }
  order.edges.push(
    link('intake', 'normalize', 'raw'),
    link('normalize', 'price', 'order', 0.32),
    link('normalize', 'stock-check', 'items', 0.73),
    link('price', 'approve', 'total', 0.5, 0.32),
    link('stock-check', 'approve', 'stock', 0.5, 0.73),
  );
  const shipping = { ...blankProcess('Отгрузка заказа'), id: 'shipping' };
  shipping.nodes.push(
    block(
      'transfer',
      'Заказ к отгрузке',
      'input',
      80,
      120,
      5,
      ['result'],
      ['result'],
      'Принимает подтверждённый заказ из процесса обработки.',
    ),
    block(
      'dispatch',
      'Передача на склад',
      'step',
      430,
      120,
      3,
      ['result'],
      [],
      'Передаёт позиции на комплектацию и использует резерв при выдаче.',
    ),
  );
  shipping.edges.push(link('transfer', 'dispatch', 'result'));
  return {
    version: 1,
    name: 'Операционная модель',
    datasets,
    processes: [order, shipping],
    links: [
      {
        id: 'order-shipping',
        fromProcess: 'orders',
        fromNode: 'approve',
        toProcess: 'shipping',
        toNode: 'transfer',
        data: ['result'],
      },
    ],
  };
}
