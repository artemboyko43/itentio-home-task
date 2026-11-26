import { HttpException } from '@nestjs/common';

export class DomainException extends HttpException {
  readonly code: string;
  readonly title: string;
  readonly detail: string;

  constructor(status: number, code: string, title: string, detail: string) {
    super({ code, title, detail }, status);
    this.code = code;
    this.title = title;
    this.detail = detail;
  }
}
