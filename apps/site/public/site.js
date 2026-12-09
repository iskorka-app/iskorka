// Iskorka site behaviour: the hero's spark keeps sparking after its CSS intro, the "Two ecosystems" carousel, the
// Features page's recordings, and the install command's Copy button.
// All stay idle off screen and in hidden tabs; under prefers-reduced-motion the spark is still, no video plays, and
// the carousel moves only on a click.

// The hero spark. styles.css draws it, ignites it and throws the first sparks once (INTRO_MS); from then on small
// sparks fly out of the core at random moments, and now and then the core flares and throws a handful. Kept cheap:
// at most MAX_SPARKS tiny elements alive, only transform and opacity animated, nothing scheduled off screen.
(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const INTRO_MS = 4200;
  const AMBIENT_AFTER_MS = 2600;
  const GAP_MS = [700, 1600];
  const FLARE_EVERY_MS = [8000, 12000];
  const FLARE_SPARKS = [4, 6];
  const MAX_SPARKS = 7;
  const FLIGHT_MS = [1600, 2700];
  const SPARK_RED = '#e8430f';
  const HAIRLINE_SHARE = 0.33;

  const rand = (low, high) => low + Math.random() * (high - low);
  const sparkPath = (size, waist) => {
    const w = size * waist;
    return `M0 ${-size} C${w} ${-w} ${w} ${-w} ${size} 0 C${w} ${w} ${w} ${w} 0 ${size} C${-w} ${w} ${-w} ${w} ${-size} 0 C${-w} ${-w} ${-w} ${-w} 0 ${-size} Z`;
  };

  for (const svg of document.querySelectorAll('svg[data-ambient]')) {
    const layer = svg.querySelector('.sparks');
    const core = svg.querySelector('.core');
    const ripples = [...svg.querySelectorAll('.ripple')];
    const cx = Number(svg.dataset.cx);
    const cy = Number(svg.dataset.cy);
    let alive = 0;
    let timer = 0;
    let visible = false;
    let seen = false;
    let started = false;
    let flareAt = 0;

    // One spark: flies along its direction, falls a little as it goes, spins and fades.
    function spawn() {
      if (alive >= MAX_SPARKS) return;
      alive += 1;
      const angle = rand(0, Math.PI * 2);
      const distance = rand(90, 175);
      const dx = Math.cos(angle) * distance;
      const dy = Math.sin(angle) * distance * 0.82;
      const drop = rand(20, 55);
      const spin = (Math.random() < 0.5 ? -1 : 1) * rand(90, 260);
      const size = rand(4, 11);
      const hairline = Math.random() < HAIRLINE_SHARE;
      const origin = document.createElementNS(SVG_NS, 'g');
      const move = document.createElementNS(SVG_NS, 'g');
      const fall = document.createElementNS(SVG_NS, 'g');
      const shape = document.createElementNS(SVG_NS, 'path');
      origin.setAttribute('transform', `translate(${cx} ${cy})`);
      shape.setAttribute('d', sparkPath(hairline ? size * 1.3 : size, 0.16));
      if (hairline) {
        shape.setAttribute('class', 'hair');
      } else {
        shape.setAttribute('fill', SPARK_RED);
        shape.setAttribute('stroke', 'none');
      }
      shape.style.transformBox = 'fill-box';
      shape.style.transformOrigin = 'center';
      fall.append(shape);
      move.append(fall);
      origin.append(move);
      layer.append(origin);
      const timing = { duration: rand(...FLIGHT_MS), fill: 'forwards' };
      move.animate([{ transform: 'translate(0px, 0px)' }, { transform: `translate(${dx}px, ${dy}px)` }], { ...timing, easing: 'cubic-bezier(.12, .75, .3, 1)' });
      fall.animate([{ transform: 'translateY(0px)' }, { transform: `translateY(${drop}px)` }], { ...timing, easing: 'cubic-bezier(.6, 0, .9, .55)' });
      const done = () => {
        origin.remove();
        alive -= 1;
      };
      shape.animate([
        { transform: 'rotate(0deg) scale(0)', opacity: 0 },
        { transform: 'rotate(0deg) scale(1)', opacity: 1, offset: 0.06 },
        { opacity: 1, offset: 0.6 },
        { transform: `rotate(${spin}deg) scale(.3)`, opacity: 0 },
      ], { ...timing, easing: 'ease-out' }).finished.then(done, done);
    }

    function flare() {
      core.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.35)', offset: 0.3 }, { transform: 'scale(1)' }], { duration: 650, easing: 'ease-out' });
      ripples.forEach((ripple, index) => ripple.animate(
        [{ transform: 'scale(.4)', opacity: 0 }, { opacity: 0.45, offset: 0.12 }, { transform: 'scale(2.6)', opacity: 0 }],
        { duration: 1800, delay: index * 300, easing: 'ease-out' },
      ));
      const count = Math.round(rand(...FLARE_SPARKS));
      for (let index = 0; index < count; index += 1) spawn();
    }

    function tick() {
      timer = 0;
      if (!visible || document.hidden) return;
      if (performance.now() >= flareAt) {
        flare();
        flareAt = performance.now() + rand(...FLARE_EVERY_MS);
      } else {
        spawn();
      }
      timer = setTimeout(tick, rand(...GAP_MS));
    }

    function resume() {
      if (started && !timer && visible && !document.hidden) timer = setTimeout(tick, rand(...GAP_MS));
    }

    // The CSS intro and the twinkles run only while the spark is on screen, and the intro waits for the first look.
    svg.classList.add('paused');
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      svg.classList.toggle('paused', !visible);
      if (visible && !seen) {
        seen = true;
        setTimeout(() => {
          started = true;
          flareAt = performance.now() + rand(...FLARE_EVERY_MS);
          resume();
        }, AMBIENT_AFTER_MS);
        // The intro's own sparks have landed by now; their elements are no longer needed.
        setTimeout(() => svg.querySelectorAll('.fly').forEach((spark) => spark.remove()), INTRO_MS + 500);
      }
      resume();
    }).observe(svg);
    document.addEventListener('visibilitychange', resume);
  }
})();

// "Two ecosystems" carousel: recordings of the app in TypeScript, Elixir and Gleam, and a screenshot of a JavaScript
// tab in Browser. It advances when the bar on the active language button finishes its CSS animation. A video's bar
// lasts as long as the video, read from the file once its metadata loads; the screenshot's lasts 5 s. Scrolling the
// block off screen or hiding the tab pauses the bar and the video. Hovering or focusing the block pauses only the bar:
// the video plays on (a click on a language starts it from the top), and the slide stays until the pointer or the
// focus leaves. The videos load only once the block comes near. Under prefers-reduced-motion the bar is hidden and
// nothing plays: each video shows its poster, the last frame.
(() => {
  const VISIBLE_SHARE = 0.4;
  const NEAR_MARGIN = '600px 0px';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  for (const block of document.querySelectorAll('.eco')) {
    const slides = [...block.querySelectorAll('.slide')];
    const buttons = [...block.querySelectorAll('button[data-slide]')];
    const videoAt = (index) => (slides[index] instanceof HTMLVideoElement ? slides[index] : null);
    let active = 0;
    let visible = false;
    let hovered = false;
    let focused = false;

    // Restarts the bar even when the same button is pressed again.
    const restartBar = (index) => {
      const bar = buttons[index].querySelector('.tick');
      bar.style.animation = 'none';
      bar.getBoundingClientRect();
      bar.style.animation = '';
    };

    const update = () => {
      block.classList.toggle('paused', !visible || hovered || focused || document.hidden);
      const video = videoAt(active);
      if (!video || reducedMotion) return;
      // play() on an ended video would start it over, so a video that is done stays on its last frame. A refused play
      // (Low Power Mode on iOS) leaves the poster up while the bar runs.
      if (visible && !document.hidden) {
        if (!video.ended) video.play().catch(() => {});
      } else {
        video.pause();
      }
    };

    const show = (index) => {
      videoAt(active)?.pause();
      active = index;
      slides.forEach((slide, i) => {
        slide.classList.toggle('is-active', i === index);
        if (i === index) slide.removeAttribute('aria-hidden');
        else slide.setAttribute('aria-hidden', 'true');
      });
      buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
      restartBar(index);
      const video = videoAt(index);
      if (video && !reducedMotion && video.readyState > 0) video.currentTime = 0;
      update();
    };

    slides.forEach((slide, index) => {
      if (!(slide instanceof HTMLVideoElement)) return;
      const useDuration = () => {
        if (!Number.isFinite(slide.duration)) return;
        buttons[index].style.setProperty('--tick', `${slide.duration}s`);
        if (index === active) restartBar(index);
      };
      if (slide.readyState > 0) useDuration();
      slide.addEventListener('loadedmetadata', useDuration);
    });

    buttons.forEach((button, index) => {
      button.addEventListener('click', () => show(index));
      button.querySelector('.tick').addEventListener('animationend', () => show((index + 1) % slides.length));
    });
    block.addEventListener('pointerenter', () => {
      hovered = true;
      update();
    });
    block.addEventListener('pointerleave', () => {
      hovered = false;
      update();
    });
    block.addEventListener('focusin', () => {
      focused = true;
      update();
    });
    block.addEventListener('focusout', () => {
      focused = false;
      update();
    });
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    }, { threshold: VISIBLE_SHARE }).observe(block);
    if (!reducedMotion) {
      const near = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) return;
        near.disconnect();
        for (const slide of slides) if (slide instanceof HTMLVideoElement) slide.preload = 'auto';
      }, { rootMargin: NEAR_MARGIN });
      near.observe(block);
    }
    document.addEventListener('visibilitychange', update);
    update();
  }
})();

// The Features page's recordings: each row's video loops while at least half of it is on screen and pauses when it
// scrolls away or the tab is hidden. A video loads only once it comes near. Under prefers-reduced-motion nothing loads
// or plays: each shows its poster, the last frame, which is the row's still.
(() => {
  const clips = [...document.querySelectorAll('video.clip')];
  if (!clips.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const VISIBLE_SHARE = 0.5;
  const NEAR_MARGIN = '600px 0px';
  const visible = new Set();

  const update = (video) => {
    // A refused play (Low Power Mode on iOS) leaves the poster up, which is the row's still.
    if (visible.has(video) && !document.hidden) video.play().catch(() => {});
    else video.pause();
  };
  const near = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.preload = 'auto';
      near.unobserve(entry.target);
    }
  }, { rootMargin: NEAR_MARGIN });
  const seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target);
      else visible.delete(entry.target);
      update(entry.target);
    }
  }, { threshold: VISIBLE_SHARE });
  for (const video of clips) {
    near.observe(video);
    seen.observe(video);
  }
  document.addEventListener('visibilitychange', () => clips.forEach(update));
})();

// The install command's Copy button. It copies the command's own text, never the selection, so the "$" prompt stays
// out. Where the clipboard is not available it selects the command for ⌘C instead. The live region says what happened.
(() => {
  const RESET_MS = 2000;
  for (const button of document.querySelectorAll('button[data-copy]')) {
    const source = document.getElementById(button.dataset.copy);
    const status = document.getElementById(button.dataset.status);
    const label = button.textContent;
    let timer = 0;
    const report = (shown, spoken) => {
      button.textContent = shown;
      status.textContent = spoken;
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.textContent = label;
        status.textContent = '';
      }, RESET_MS);
    };
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(source.textContent);
        report('Copied', 'The install command is copied.');
      } catch {
        getSelection().selectAllChildren(source);
        report('Press ⌘C', 'The install command is selected. Press Command C to copy it.');
      }
    });
  }
})();
