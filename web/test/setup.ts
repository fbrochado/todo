import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom may lack modal dialogs; the real focus trap is the browser's.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};

afterEach(cleanup);
