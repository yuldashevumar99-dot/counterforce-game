import type { TheaterFrame } from './types';
import type { TheaterScene } from './scene';
import './styles.css';

/**
 * COUNTERFORCE — integrated local theater panel.
 *
 * The panel is a passive view layer. It owns no simulation state and no
 * animation loop: the root application keeps driving requestAnimationFrame and
 * calls render() with the current frame every tick — including while the
 * simulation is paused, so orbiting the camera stays responsive.
 *
 * The Babylon scene module is only imported when the panel is opened, so the
 * strategic map boots without paying for the 3D runtime.
 */

export interface TheaterPanelCallbacks {
  getFrame: () => TheaterFrame | null;
  onSelect: (id: number) => void;
  onChange: (active: boolean) => void;
  onError: (message: string) => void;
}

export interface TheaterPanel {
  readonly active: boolean;
  readonly loading: boolean;
  toggle(): Promise<void>;
  close(): void;
  render(frame: TheaterFrame): void;
  resize(): void;
  focusSelected(): void;
  overview(): void;
  stats(): ReturnType<TheaterScene['stats']> | null;
  dispose(): void;
}

/** Element type of the site list, resolved without an index-signature read. */
type TheaterSite = TheaterFrame['sites'] extends readonly (infer S)[] ? S : never;

const TITLE_TEXT = 'LOCAL THEATER';
const HINT_TEXT = 'Representative terrain · drag to orbit · scroll to zoom';
const LOADING_TEXT = 'Building local theater…';
const OVERVIEW_LABEL = 'Overview';
const FOCUS_LABEL = 'Focus selected';
const QUALITY_BALANCED_LABEL = 'Balanced';
const QUALITY_LOW_LABEL = 'Low load';
const CLOSE_LABEL = 'Strategic map';
const NO_SELECTION_TEXT = 'Area overview';

function toMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  if (typeof error === 'string' && error.length > 0) {
    return error;
  }
  return 'unknown error';
}

/** Header subject line: known name, reporting state and condition only. */
function describeSite(site: TheaterSite): string {
  const parts: string[] = [];
  const name = site.label.trim();
  parts.push(name.length > 0 ? name : site.kind);
  parts.push(site.state === 'current' ? 'Current' : 'Last known');
  if (site.maxHp > 0) {
    const ratio = site.hp / site.maxHp;
    const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    parts.push('Condition ' + String(percent) + '%');
  }
  if (site.rounds !== null) {
    parts.push(String(site.rounds) + ' rds');
  }
  return parts.join(' · ');
}

export function createTheaterPanel(host: HTMLElement, callbacks: TheaterPanelCallbacks): TheaterPanel {
  const doc: Document = host.ownerDocument;
  const view = doc.defaultView;

  const panel = doc.createElement('section');
  panel.id = 'cf-theater-panel';
  panel.className = 'cf-theater-panel';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Local theater view');
  panel.hidden = true;

  let canvas: HTMLCanvasElement = createCanvas();
  panel.appendChild(canvas);

  const header = doc.createElement('header');
  header.className = 'cf-theater-header';

  const title = doc.createElement('h2');
  title.className = 'cf-theater-title';
  title.textContent = TITLE_TEXT;

  const subject = doc.createElement('p');
  subject.className = 'cf-theater-subject';
  subject.textContent = NO_SELECTION_TEXT;

  header.appendChild(title);
  header.appendChild(subject);
  panel.appendChild(header);

  const toolbar = doc.createElement('div');
  toolbar.className = 'cf-theater-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Local theater controls');

  const overviewButton = createButton('cf-theater-overview', OVERVIEW_LABEL);
  const focusButton = createButton('cf-theater-focus', FOCUS_LABEL);
  const qualityButton = createButton('cf-theater-quality', QUALITY_BALANCED_LABEL);
  qualityButton.setAttribute('aria-pressed', 'false');
  qualityButton.title = 'Toggle render load';
  const closeButton = createButton('cf-theater-close', CLOSE_LABEL);
  closeButton.classList.add('cf-theater-button-close');
  closeButton.title = 'Return to the strategic map';

  const hint = doc.createElement('span');
  hint.className = 'cf-theater-hint';
  hint.textContent = HINT_TEXT;

  toolbar.appendChild(overviewButton);
  toolbar.appendChild(focusButton);
  toolbar.appendChild(qualityButton);
  toolbar.appendChild(closeButton);
  toolbar.appendChild(hint);
  panel.appendChild(toolbar);

  const status = doc.createElement('div');
  status.className = 'cf-theater-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.hidden = true;
  panel.appendChild(status);

  host.appendChild(panel);

  let scene: TheaterScene | null = null;
  let active = false;
  let loading = false;
  let disposed = false;
  let lowQuality = false;
  let generation = 0;
  let lastSubject = '';
  let controlsKey = '';

  overviewButton.addEventListener('click', onOverviewClick);
  focusButton.addEventListener('click', onFocusClick);
  qualityButton.addEventListener('click', onQualityClick);
  closeButton.addEventListener('click', onCloseClick);

  let observer: ResizeObserver | null = null;
  if (view !== null && typeof view.ResizeObserver === 'function') {
    observer = new view.ResizeObserver(() => {
      resize();
    });
    observer.observe(host);
  }

  updateSubject(callbacks.getFrame());
  updateControls(false, false);

  function createCanvas(): HTMLCanvasElement {
    const element = doc.createElement('canvas');
    element.id = 'cf-theater-canvas';
    element.className = 'cf-theater-canvas';
    element.tabIndex = 0;
    element.setAttribute('aria-label', 'Local theater terrain view. Drag to orbit, scroll to zoom.');
    return element;
  }

  function createButton(id: string, label: string): HTMLButtonElement {
    const button = doc.createElement('button');
    button.type = 'button';
    button.id = id;
    button.className = 'cf-theater-button';
    button.textContent = label;
    return button;
  }

  function setStatus(text: string): void {
    if (text.length === 0) {
      status.textContent = '';
      status.hidden = true;
      return;
    }
    status.textContent = text;
    status.hidden = false;
  }

  function updateSubject(frame: TheaterFrame | null): void {
    let text = NO_SELECTION_TEXT;
    if (frame !== null && frame.selectedId !== null) {
      const id = frame.selectedId;
      const site = frame.sites.find((candidate) => candidate.id === id);
      text = site === undefined ? 'Contact ' + String(id) + ' · No data' : describeSite(site);
    }
    if (text === lastSubject) {
      return;
    }
    lastSubject = text;
    subject.textContent = text;
  }

  function updateControls(ready: boolean, hasSelection: boolean): void {
    const key = (ready ? 'r' : '-') + (hasSelection ? 's' : '-');
    if (key === controlsKey) {
      return;
    }
    controlsKey = key;
    overviewButton.disabled = !ready;
    qualityButton.disabled = !ready;
    focusButton.disabled = !ready || !hasSelection;
  }

  function handleSelect(id: number): void {
    if (disposed) {
      return;
    }
    callbacks.onSelect(id);
    updateSubject(callbacks.getFrame());
  }

  /** A scene level failure is terminal: fall back to the strategic map. */
  function handleSceneFailure(error: unknown): void {
    const message = toMessage(error);
    close();
    callbacks.onError('Local theater stopped — ' + message + '. Returning to the strategic map.');
  }

  function releaseCanvas(hadScene: boolean): void {
    const previous = canvas;
    try { if (hadScene) {
      const gl2 = previous.getContext('webgl2');
      const gl1 = gl2 === null ? previous.getContext('webgl') : null;
      if (gl2 !== null) {
        const lose = gl2.getExtension('WEBGL_lose_context');
        if (lose !== null) {
          lose.loseContext();
        }
      } else if (gl1 !== null) {
        const lose = gl1.getExtension('WEBGL_lose_context');
        if (lose !== null) {
          lose.loseContext();
        }
      } }
    } catch {
      // The context may already be gone; the replacement below is authoritative.
    }
    const fresh = createCanvas();
    const parent = previous.parentNode;
    if (parent !== null) {
      parent.replaceChild(fresh, previous);
    } else {
      panel.insertBefore(fresh, panel.firstChild);
    }
    canvas = fresh;
  }

  function teardown(): void {
    const current = scene;
    scene = null;
    if (current !== null) {
      try {
        current.dispose();
      } catch (error) {
        callbacks.onError('Local theater cleanup failed — ' + toMessage(error) + '.');
      }
    }
    releaseCanvas(current !== null);
    setStatus('');
    panel.removeAttribute('aria-busy');
    panel.hidden = true;
    lastSubject = '';
    subject.textContent = NO_SELECTION_TEXT;
    controlsKey = '';
    updateControls(false, false);
  }

  function failOpen(error: unknown): void {
    generation += 1;
    active = false;
    loading = false;
    teardown();
    callbacks.onChange(false);
    callbacks.onError('Local theater unavailable — ' + toMessage(error) + '. Returning to the strategic map.');
  }

  async function open(): Promise<void> {
    if (disposed || active || loading) {
      return;
    }
    const token = generation + 1;
    generation = token;
    active = true;
    loading = true;
    panel.hidden = false;
    panel.setAttribute('aria-busy', 'true');
    setStatus(LOADING_TEXT);
    updateSubject(callbacks.getFrame());
    updateControls(false, false);
    callbacks.onChange(true);

    try {
      const module = await import('./scene');
      if (token !== generation || disposed) {
        return;
      }
      const created = await module.createTheaterScene(canvas, handleSelect);
      if (token !== generation || disposed) {
        // Closed while loading: the scene is orphaned, drop it immediately.
        try {
          created.dispose();
        } catch (error) {
          callbacks.onError('Local theater cleanup failed — ' + toMessage(error) + '.');
        }
        return;
      }

      scene = created;
      loading = false;
      panel.removeAttribute('aria-busy');
      setStatus('');
      created.setQuality(lowQuality);
      created.resize();

      const frame = callbacks.getFrame();
      if (frame !== null) {
        updateSubject(frame);
        updateControls(true, frame.selectedId !== null);
        created.update(frame);
      } else {
        updateControls(true, false);
      }
      created.render();
    } catch (error) {
      if (token !== generation || disposed) {
        return;
      }
      failOpen(error);
    }
  }

  function close(): void {
    if (disposed) {
      return;
    }
    const wasEngaged = active || loading;
    generation += 1;
    active = false;
    loading = false;
    teardown();
    if (wasEngaged) {
      callbacks.onChange(false);
    }
  }

  async function toggle(): Promise<void> {
    if (disposed) {
      return;
    }
    if (active || loading) {
      close();
      return;
    }
    await open();
  }

  function render(frame: TheaterFrame): void {
    if (disposed || !active) {
      return;
    }
    updateSubject(frame);
    const current = scene;
    updateControls(current !== null, frame.selectedId !== null);
    if (current === null) {
      return;
    }
    try {
      current.update(frame);
      current.render();
    } catch (error) {
      handleSceneFailure(error);
    }
  }

  function resize(): void {
    const current = scene;
    if (disposed || current === null) {
      return;
    }
    try {
      current.resize();
    } catch (error) {
      handleSceneFailure(error);
    }
  }

  function focusSelected(): void {
    const current = scene;
    if (disposed || !active || current === null) {
      return;
    }
    try {
      current.focusSelected();
    } catch (error) {
      handleSceneFailure(error);
    }
  }

  function overview(): void {
    const current = scene;
    if (disposed || !active || current === null) {
      return;
    }
    try {
      current.overview();
    } catch (error) {
      handleSceneFailure(error);
    }
  }

  function stats(): ReturnType<TheaterScene['stats']> | null {
    const current = scene;
    if (disposed || !active || current === null) {
      return null;
    }
    try {
      return current.stats();
    } catch (error) {
      handleSceneFailure(error);
      return null;
    }
  }

  function onOverviewClick(): void {
    overview();
  }

  function onFocusClick(): void {
    focusSelected();
  }

  function onQualityClick(): void {
    lowQuality = !lowQuality;
    qualityButton.textContent = lowQuality ? QUALITY_LOW_LABEL : QUALITY_BALANCED_LABEL;
    qualityButton.setAttribute('aria-pressed', lowQuality ? 'true' : 'false');
    const current = scene;
    if (current === null) {
      return;
    }
    try {
      current.setQuality(lowQuality);
    } catch (error) {
      handleSceneFailure(error);
    }
  }

  function onCloseClick(): void {
    close();
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    close();
    disposed = true;
    if (observer !== null) {
      observer.disconnect();
      observer = null;
    }
    overviewButton.removeEventListener('click', onOverviewClick);
    focusButton.removeEventListener('click', onFocusClick);
    qualityButton.removeEventListener('click', onQualityClick);
    closeButton.removeEventListener('click', onCloseClick);
    panel.remove();
  }

  return {
    get active(): boolean {
      return active;
    },
    get loading(): boolean {
      return loading;
    },
    toggle,
    close,
    render,
    resize,
    focusSelected,
    overview,
    stats,
    dispose
  };
}
