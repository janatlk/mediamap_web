// Контакты проекта.
//
// Лежат отдельно от словаря: это не текст, а данные — они одинаковы на всех
// языках, и менять их придётся в одном месте, а не в каждом переводе.
//
// Декабрь 2026: Telegram — наш бот @mediamapkg_bot (в нём проверка
// сообщений, подача о нарушении и «Написать нам»); прежний @mediamap_kg
// не отвечал. Почта — admin.mediamap@gmail.com. Телефон пуст, пока проект
// не пришлёт новый номер: пустой — карточка телефона на сайте не
// показывается.

export const CONTACTS = {
  telegram: "https://t.me/mediamapkg_bot",
  telegramName: "@mediamapkg_bot",
  /** QR на ту же ссылку — для тех, кто смотрит сайт с компьютера. */
  telegramQr: "/contact/telegram-bot-qr.svg",
  email: "admin.mediamap@gmail.com",
  phone: "" as string,
} as const;

/** Телефон без пробелов и скобок — для ссылки tel:. */
export const phoneHref = `tel:${CONTACTS.phone.replace(/[^\d+]/g, "")}`;
