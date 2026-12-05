import type {
  EmailCodeDelivery,
  SignInCodeMessage,
} from "@/server/auth/email-delivery";

export class FakeEmailCodeDelivery implements EmailCodeDelivery {
  readonly messages: SignInCodeMessage[] = [];

  async sendSignInCode(message: SignInCodeMessage) {
    this.messages.push(message);
  }

  codeFor(email: string) {
    return this.messages.findLast((message) => message.email === email)?.code;
  }
}
