/*
  Какой рассказ заявителя видят посторонние.

  Заявитель пишет нам, а не в газету: в тексте бывает его имя, телефон,
  адрес. Проверяющий правит публичный вариант, а исходный рассказ остаётся
  как прислан — его видят сотрудники и сам заявитель.

  Правило одно на всех, кто показывает случай наружу или ищет по нему.
  Читать authorComment напрямую публичному коду нельзя.
*/

type Comments = { authorComment: string | null; publicComment: string | null };

/**
 * Публичный вариант рассказа. Null — показывать нечего.
 *
 * null в publicComment значит «не правили» — тогда исходный текст. Пустая
 * строка значит «решили не показывать», и подставлять вместо неё исходный
 * текст нельзя: ради этого поле и очистили.
 */
export function publicCommentOf(row: Comments): string | null {
  const text = row.publicComment ?? row.authorComment;
  return text?.trim() ? text : null;
}

/** Браузер шлёт переносы из textarea как \r\n, а в базе они бывают любыми. */
const plain = (text: string) => text.replace(/\r\n?/g, "\n").trim();

/**
 * Что записать в publicComment после правки. undefined — не трогать.
 *
 * was — текст, который стоял в поле, когда карточку открыли. Поле не
 * тронули — не пишем ничего: иначе вкладка, открытая до правки коллеги,
 * вернула бы на сайт телефон, который тот уже убрал.
 */
export function editedComment(
  original: string | null,
  was: string,
  now: string,
): string | null | undefined {
  // Рассказа не было — и публичному варианту взяться неоткуда.
  if (!original?.trim()) return undefined;
  const text = plain(now);
  if (text === plain(was)) return undefined;
  // Вернули исходный текст — значит правки больше нет.
  return text === plain(original) ? null : text;
}
