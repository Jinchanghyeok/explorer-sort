import * as vscode from 'vscode';
import { en } from './locales/en';
import type { Messages } from './locales/en';
import { ko } from './locales/ko';
import { ptBr } from './locales/pt-br';

const localeMap: Record<string, Messages> = {
  en,
  ko,
  'pt-br': ptBr,
};

export class I18n {
  private static messages: Messages = en;

  public static init(): void {
    const locale = vscode.env.language.toLowerCase();
    // Exact match → language prefix fallback → English
    this.messages =
      localeMap[locale] ??
      localeMap[locale.split('-')[0]] ??
      en;
  }

  public static t(key: keyof Messages, ...args: string[]): string {
    let message: string = this.messages[key];
    args.forEach((arg, i) => {
      message = message.split(`{${i}}`).join(arg);
    });
    return message;
  }
}
