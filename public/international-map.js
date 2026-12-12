'use strict';

window.createInternationalMap = (url) => {
  const frame = document.createElement('div');
  frame.className = 'international-map-frame';
  const scroll = document.createElement('div');
  scroll.className = 'international-map-scroll';
  const image = document.createElement('img');
  image.src = url;
  image.alt = 'Westland High School map';
  scroll.append(image);
  const controls = document.createElement('div');
  controls.className = 'international-map-controls';
  const zoomIn = document.createElement('button');
  const zoomOut = document.createElement('button');
  zoomIn.type = zoomOut.type = 'button';
  zoomIn.setAttribute('aria-label', 'Zoom in');
  zoomOut.setAttribute('aria-label', 'Zoom out');
  zoomIn.textContent = '+';
  zoomOut.textContent = '−';
  controls.append(zoomIn, zoomOut);
  const levels = [100, 150, 220, 300];
  let level = 0;
  function update() {
    image.style.width = `${levels[level]}%`;
    scroll.classList.toggle('zoomed', level > 0);
    zoomIn.disabled = level === levels.length - 1;
    zoomOut.disabled = level === 0;
  }
  zoomIn.addEventListener('click', () => { if (level < levels.length - 1) { level++; update(); } });
  zoomOut.addEventListener('click', () => { if (level > 0) { level--; update(); } });
  frame.append(scroll, controls);
  update();
  return frame;
};

const schoolMap = document.getElementById('international-school-map');
if (schoolMap) schoolMap.replaceChildren(window.createInternationalMap(schoolMap.dataset.src));
