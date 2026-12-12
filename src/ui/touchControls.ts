import { clamp } from '../core/noise';
import { computeJoystickVector } from '../core/touchMath';

export interface TouchControlsCallbacks {
  onMove: (forward: number, right: number, sprint: boolean) => void;
  onLook: (dx: number, dy: number) => void;
  onJumpChange: (held: boolean) => void;
  onPrimaryAction: () => void;
  onInteract: () => void;
  onRoast: () => void;
  onRotateBuild: () => void;
  onDemolishBuild: () => void;
}

export interface TouchContextState {
  buildMode: boolean;
  primaryLabel: string;
  canInteract: boolean;
  interactLabel: string;
  canRoast: boolean;
}

const DEFAULT_JOYSTICK_RADIUS = 48;
const MIN_JOYSTICK_RADIUS = 42;
const MAX_JOYSTICK_RADIUS = 54;
const LOOK_DELTA_CLAMP = 180;
const TAP_MAX_DURATION_MS = 220;
const TAP_MAX_MOVEMENT_PX = 12;

function findTouchById(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i++) {
    const touch = list.item(i);
    if (touch && touch.identifier === id) {
      return touch;
    }
  }
  return null;
}

function createTouchButton(className: string, text: string, ariaLabel: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = text;
  btn.setAttribute('aria-label', ariaLabel);
  return btn;
}

export class TouchControls {
  private readonly container: HTMLElement;
  private readonly lookSurface: HTMLElement;
  private readonly callbacks: TouchControlsCallbacks;
  private readonly unbindFns: Array<() => void> = [];

  private readonly joystickZone: HTMLDivElement;
  private readonly joystickBase: HTMLDivElement;
  private readonly joystickNub: HTMLDivElement;
  private readonly actionsCluster: HTMLDivElement;
  private readonly primaryBtn: HTMLButtonElement;
  private readonly interactBtn: HTMLButtonElement;
  private readonly jumpBtn: HTMLButtonElement;
  private readonly roastBtn: HTMLButtonElement;
  private readonly rotateBtn: HTMLButtonElement;
  private readonly demolishBtn: HTMLButtonElement;

  private enabled = true;
  private disposed = false;

  // Joystick tracking
  private joystickTouchId: number | null = null;
  private joystickOriginX = 0;
  private joystickOriginY = 0;
  private joystickMaxRadius = DEFAULT_JOYSTICK_RADIUS;
  private joystickHasMoved = false;

  // Look & tap tracking
  private lookTouchId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private lookStartTime = 0;
  private lookTotalDistance = 0;

  // Jump button tracking
  private jumpTouchId: number | null = null;
  private jumpPointerActive = false;
  private jumpHeld = false;

  // Dirty-checked context cache
  private lastContext: TouchContextState | null = null;

  constructor(
    container: HTMLElement,
    lookSurface: HTMLElement,
    callbacks: TouchControlsCallbacks,
  ) {
    this.container = container;
    this.lookSurface = lookSurface;
    this.callbacks = callbacks;

    this.joystickZone = document.createElement('div');
    this.joystickZone.className = 'touch-joystick-zone';

    this.joystickBase = document.createElement('div');
    this.joystickBase.className = 'touch-joystick-base';

    this.joystickNub = document.createElement('div');
    this.joystickNub.className = 'touch-joystick-nub';
    this.joystickNub.style.transform = 'translate3d(0px, 0px, 0)';

    this.joystickBase.appendChild(this.joystickNub);
    this.joystickZone.appendChild(this.joystickBase);

    this.actionsCluster = document.createElement('div');
    this.actionsCluster.className = 'touch-actions-cluster';

    this.primaryBtn = createTouchButton('touch-btn touch-btn-primary', 'USE', 'Primary action');
    this.interactBtn = createTouchButton('touch-btn touch-btn-interact', 'USE', 'Interact');
    this.jumpBtn = createTouchButton('touch-btn touch-btn-jump', 'JUMP', 'Jump or swim up');
    this.roastBtn = createTouchButton(
      'touch-btn touch-btn-roast hidden',
      'ROAST',
      'Roast food on campfire',
    );
    this.rotateBtn = createTouchButton(
      'touch-btn touch-btn-build-sub touch-btn-rotate hidden',
      '↻',
      'Rotate structure',
    );
    this.demolishBtn = createTouchButton(
      'touch-btn touch-btn-build-sub touch-btn-demolish hidden',
      '✕',
      'Demolish structure',
    );

    this.actionsCluster.append(
      this.rotateBtn,
      this.demolishBtn,
      this.roastBtn,
      this.interactBtn,
      this.jumpBtn,
      this.primaryBtn,
    );

    this.container.append(this.joystickZone, this.actionsCluster);

    this.updateContext({
      buildMode: false,
      primaryLabel: 'USE',
      canInteract: false,
      interactLabel: 'USE',
      canRoast: false,
    });

    this.bindEvents();
  }

  private addListener<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    listener: (e: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, listener as EventListener, options);
    this.unbindFns.push(() => target.removeEventListener(type, listener as EventListener, options));
  }

  private addWindowListener<K extends keyof WindowEventMap>(
    type: K,
    listener: (e: WindowEventMap[K]) => void,
  ): void {
    window.addEventListener(type, listener as EventListener);
    this.unbindFns.push(() => window.removeEventListener(type, listener as EventListener));
  }

  private bindActionButton(btn: HTMLButtonElement, action: () => void): void {
    this.addListener(
      btn,
      'touchstart',
      (e: TouchEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!this.enabled || this.disposed) return;
        btn.classList.add('active');
        action();
      },
      { passive: false },
    );

    const clearActive = (e: TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();
      btn.classList.remove('active');
    };
    this.addListener(btn, 'touchend', clearActive, { passive: false });
    this.addListener(btn, 'touchcancel', clearActive, { passive: false });

    this.addListener(btn, 'pointerdown', (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      e.preventDefault();
      e.stopPropagation();
      if (!this.enabled || this.disposed) return;
      btn.classList.add('active');
      action();
    });

    const clearPointerActive = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      btn.classList.remove('active');
    };
    this.addListener(btn, 'pointerup', clearPointerActive);
    this.addListener(btn, 'pointercancel', clearPointerActive);
    this.addListener(btn, 'pointerleave', clearPointerActive);
  }

  private bindEvents(): void {
    // Joystick touch listeners
    this.addListener(
      this.joystickZone,
      'touchstart',
      (e: TouchEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!this.enabled || this.disposed || this.joystickTouchId !== null) return;
        const touch = e.changedTouches.item(0);
        if (!touch) return;

        this.joystickTouchId = touch.identifier;
        const rect = this.joystickBase.getBoundingClientRect();
        const hasLayout = rect.width > 0 && rect.height > 0;
        this.joystickOriginX = hasLayout ? rect.left + rect.width * 0.5 : touch.clientX;
        this.joystickOriginY = hasLayout ? rect.top + rect.height * 0.5 : touch.clientY;
        this.joystickMaxRadius = hasLayout
          ? clamp(rect.width * 0.42, MIN_JOYSTICK_RADIUS, MAX_JOYSTICK_RADIUS)
          : DEFAULT_JOYSTICK_RADIUS;

        this.applyJoystickTouch(touch);
      },
      { passive: false },
    );

    this.addListener(
      this.joystickZone,
      'touchmove',
      (e: TouchEvent) => {
        if (this.joystickTouchId === null) return;
        const touch = findTouchById(e.changedTouches, this.joystickTouchId);
        if (!touch) return;
        e.preventDefault();
        e.stopPropagation();
        if (!this.enabled || this.disposed) {
          this.resetJoystick();
          return;
        }
        this.applyJoystickTouch(touch);
      },
      { passive: false },
    );

    const endJoystick = (e: TouchEvent) => {
      if (this.joystickTouchId === null) return;
      const touch = findTouchById(e.changedTouches, this.joystickTouchId);
      if (!touch) return;
      e.preventDefault();
      e.stopPropagation();
      this.resetJoystick();
    };
    this.addListener(this.joystickZone, 'touchend', endJoystick, { passive: false });
    this.addListener(this.joystickZone, 'touchcancel', endJoystick, { passive: false });

    // Open-screen look & tap on lookSurface
    this.addListener(
      this.lookSurface,
      'touchstart',
      (e: TouchEvent) => {
        if (!this.enabled || this.disposed) return;
        e.preventDefault();
        if (this.lookTouchId !== null) return;
        const touch = e.changedTouches.item(0);
        if (!touch) return;

        this.lookTouchId = touch.identifier;
        this.lookLastX = touch.clientX;
        this.lookLastY = touch.clientY;
        this.lookStartTime = performance.now();
        this.lookTotalDistance = 0;
      },
      { passive: false },
    );

    this.addListener(
      this.lookSurface,
      'touchmove',
      (e: TouchEvent) => {
        if (this.lookTouchId === null) return;
        const touch = findTouchById(e.changedTouches, this.lookTouchId);
        if (!touch) return;
        e.preventDefault();
        if (!this.enabled || this.disposed) {
          this.lookTouchId = null;
          return;
        }

        const rawDx = touch.clientX - this.lookLastX;
        const rawDy = touch.clientY - this.lookLastY;
        this.lookLastX = touch.clientX;
        this.lookLastY = touch.clientY;
        this.lookTotalDistance += Math.hypot(rawDx, rawDy);

        const dx = clamp(rawDx, -LOOK_DELTA_CLAMP, LOOK_DELTA_CLAMP);
        const dy = clamp(rawDy, -LOOK_DELTA_CLAMP, LOOK_DELTA_CLAMP);
        if (dx !== 0 || dy !== 0) {
          this.callbacks.onLook(dx, dy);
        }
      },
      { passive: false },
    );

    this.addListener(
      this.lookSurface,
      'touchend',
      (e: TouchEvent) => {
        if (this.lookTouchId === null) return;
        const touch = findTouchById(e.changedTouches, this.lookTouchId);
        if (!touch) return;
        e.preventDefault();

        const elapsed = performance.now() - this.lookStartTime;
        const totalDist = this.lookTotalDistance;
        this.lookTouchId = null;
        this.lookTotalDistance = 0;

        if (
          this.enabled &&
          !this.disposed &&
          elapsed < TAP_MAX_DURATION_MS &&
          totalDist < TAP_MAX_MOVEMENT_PX
        ) {
          this.callbacks.onPrimaryAction();
        }
      },
      { passive: false },
    );

    this.addListener(
      this.lookSurface,
      'touchcancel',
      (e: TouchEvent) => {
        if (this.lookTouchId === null) return;
        const touch = findTouchById(e.changedTouches, this.lookTouchId);
        if (!touch) return;
        e.preventDefault();
        this.lookTouchId = null;
        this.lookTotalDistance = 0;
      },
      { passive: false },
    );

    // Holdable Jump / Swim Up button
    this.addListener(
      this.jumpBtn,
      'touchstart',
      (e: TouchEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!this.enabled || this.disposed || this.jumpTouchId !== null) return;
        const touch = e.changedTouches.item(0);
        if (!touch) return;
        this.jumpTouchId = touch.identifier;
        this.setJumpHeld(true);
      },
      { passive: false },
    );

    const endJumpTouch = (e: TouchEvent) => {
      if (this.jumpTouchId === null) return;
      const touch = findTouchById(e.changedTouches, this.jumpTouchId);
      if (!touch) return;
      e.preventDefault();
      e.stopPropagation();
      this.jumpTouchId = null;
      this.setJumpHeld(false);
    };
    this.addListener(this.jumpBtn, 'touchend', endJumpTouch, { passive: false });
    this.addListener(this.jumpBtn, 'touchcancel', endJumpTouch, { passive: false });

    this.addListener(this.jumpBtn, 'pointerdown', (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      e.preventDefault();
      e.stopPropagation();
      if (!this.enabled || this.disposed) return;
      this.jumpPointerActive = true;
      this.setJumpHeld(true);
    });

    const endJumpPointer = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || !this.jumpPointerActive) return;
      this.jumpPointerActive = false;
      this.setJumpHeld(false);
    };
    this.addListener(this.jumpBtn, 'pointerup', endJumpPointer);
    this.addListener(this.jumpBtn, 'pointercancel', endJumpPointer);
    this.addListener(this.jumpBtn, 'pointerleave', endJumpPointer);

    // Tap action buttons
    this.bindActionButton(this.primaryBtn, () => this.callbacks.onPrimaryAction());
    this.bindActionButton(this.interactBtn, () => this.callbacks.onInteract());
    this.bindActionButton(this.roastBtn, () => this.callbacks.onRoast());
    this.bindActionButton(this.rotateBtn, () => this.callbacks.onRotateBuild());
    this.bindActionButton(this.demolishBtn, () => this.callbacks.onDemolishBuild());

    // Safety resets
    this.addWindowListener('blur', () => this.resetInput());
  }

  private applyJoystickTouch(touch: Touch): void {
    const dx = touch.clientX - this.joystickOriginX;
    const dy = touch.clientY - this.joystickOriginY;
    const output = computeJoystickVector(dx, dy, this.joystickMaxRadius);

    this.joystickHasMoved = true;
    this.joystickBase.classList.toggle('sprinting', output.sprint);
    this.joystickNub.style.transform = `translate3d(${output.clampedX.toFixed(2)}px, ${output.clampedY.toFixed(2)}px, 0)`;
    this.callbacks.onMove(output.forward, output.right, output.sprint);
  }

  private resetJoystick(): void {
    const wasActive = this.joystickTouchId !== null || this.joystickHasMoved;
    this.joystickTouchId = null;
    this.joystickHasMoved = false;
    this.joystickBase.classList.remove('sprinting');
    this.joystickNub.style.transform = 'translate3d(0px, 0px, 0)';
    if (wasActive) {
      this.callbacks.onMove(0, 0, false);
    }
  }

  private setJumpHeld(held: boolean): void {
    this.jumpBtn.classList.toggle('active', held);
    if (this.jumpHeld === held) return;
    this.jumpHeld = held;
    this.callbacks.onJumpChange(held);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.container.classList.toggle('disabled', !enabled);
    if (!enabled) {
      this.resetInput();
    }
  }

  setVisible(visible: boolean): void {
    this.container.classList.toggle('hidden', !visible);
    if (!visible) {
      this.resetInput();
    }
  }

  updateContext(ctx: TouchContextState): void {
    const prev = this.lastContext;

    if (!prev || prev.primaryLabel !== ctx.primaryLabel) {
      this.primaryBtn.textContent = ctx.primaryLabel;
    }

    if (!prev || prev.canInteract !== ctx.canInteract) {
      this.interactBtn.classList.toggle('ready', ctx.canInteract);
    }

    if (!prev || prev.interactLabel !== ctx.interactLabel) {
      this.interactBtn.textContent = ctx.interactLabel;
    }

    if (!prev || prev.canRoast !== ctx.canRoast) {
      this.roastBtn.classList.toggle('hidden', !ctx.canRoast);
    }

    if (!prev || prev.buildMode !== ctx.buildMode) {
      this.rotateBtn.classList.toggle('hidden', !ctx.buildMode);
      this.demolishBtn.classList.toggle('hidden', !ctx.buildMode);
    }

    this.lastContext = { ...ctx };
  }

  resetInput(): void {
    this.resetJoystick();
    this.lookTouchId = null;
    this.lookTotalDistance = 0;
    this.jumpTouchId = null;
    this.jumpPointerActive = false;
    this.setJumpHeld(false);

    this.primaryBtn.classList.remove('active');
    this.interactBtn.classList.remove('active');
    this.roastBtn.classList.remove('active');
    this.rotateBtn.classList.remove('active');
    this.demolishBtn.classList.remove('active');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetInput();

    for (const unbind of this.unbindFns) {
      unbind();
    }
    this.unbindFns.length = 0;

    this.joystickZone.remove();
    this.actionsCluster.remove();
  }
}
