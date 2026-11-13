import { describe, expect, it } from "vitest";
import { pushSwitchState, type PushDevice } from "./push-switch";

const chrome: PushDevice = {
  supportsPush: true,
  isIos: false,
  isStandalone: false,
  permission: "default",
  registered: false,
};

describe("pushSwitchState", () => {
  it("is off on a browser that has never been asked", () => {
    expect(pushSwitchState(chrome)).toEqual({ kind: "off" });
  });

  it("is on once permission is granted and this device is registered", () => {
    expect(
      pushSwitchState({ ...chrome, permission: "granted", registered: true })
    ).toEqual({ kind: "on" });
  });

  it("is off when permission is granted but another user registered this device", () => {
    expect(pushSwitchState({ ...chrome, permission: "granted" })).toEqual({
      kind: "off",
    });
  });

  it("is blocked when the browser denied permission, even if a token was registered", () => {
    expect(
      pushSwitchState({ ...chrome, permission: "denied", registered: true })
    ).toEqual({ kind: "blocked" });
  });

  it("is unsupported on a browser without web push", () => {
    expect(pushSwitchState({ ...chrome, supportsPush: false })).toEqual({
      kind: "unsupported",
      addToHomeScreen: false,
    });
  });

  it("points iOS Safari outside a Home Screen app to Add to Home Screen", () => {
    expect(
      pushSwitchState({ ...chrome, supportsPush: false, isIos: true })
    ).toEqual({ kind: "unsupported", addToHomeScreen: true });
  });

  it("gives no Home Screen hint inside a Home Screen app on an old iOS", () => {
    expect(
      pushSwitchState({
        ...chrome,
        supportsPush: false,
        isIos: true,
        isStandalone: true,
      })
    ).toEqual({ kind: "unsupported", addToHomeScreen: false });
  });
});
