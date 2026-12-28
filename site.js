const docs = 'https://github.com/Lurgic-error/kimepop-cli/blob/main/docs/';
const nodeVersion = document.querySelector('#node-version').value;
const goVersion = document.querySelector('#go-version').value;
const release = 'https://github.com/Lurgic-error/kimepop-cli/releases/download/v' + goVersion;
const nodeInstall = 'npm install -g ' + release + '/kimepop-' + nodeVersion + '.tgz';
const goInstall = 'go install github.com/Lurgic-error/kimepop-cli/cmd/kimepop-go@v' + goVersion;
const examples = {
  node: {
    summary: 'Build a SQLite inventory API with Kimepop Node.js ' + nodeVersion + '.',
    install: 'Use Node.js 20.19 or later with npm. Start in a new folder in a Bash or Zsh terminal.',
    guide: ['Export your Node.js API docs', docs + 'NODE-DOCS.md'],
    commands: [
      nodeInstall,
      'kimepop --version',
      'kimepop new inventory --db sqlite',
      'cd inventory',
      "kimepop add-module item --fields 'name:string!,quantity:number'",
      'npm install',
      'cp .env.example .env',
      'npm run migrate',
      'npm start'
    ]
  },
  go: {
    summary: 'Build a SQLite inventory API with Kimepop Go ' + goVersion + '.',
    install: 'Use Go 1.26 or later with the Go bin directory on your PATH. Start in a new folder in Bash or Zsh.',
    guide: ['Read the Go guide', docs + 'GO.md'],
    commands: [
      goInstall,
      'kimepop-go --version',
      'kimepop-go new inventory --db sqlite',
      'cd inventory',
      "kimepop-go add-module item --fields 'name:string!,quantity:number'",
      'APP_ENV=development AUTH_MODE=dev go run .'
    ]
  },
  both: {
    summary: 'Build a Go catalog and a Node.js vendor service in one project.',
    guide: ['Explore the service examples', docs + 'GUI.md#choose-service-boundaries'],
    commands: [nodeInstall, goInstall, 'kimepop --version', 'kimepop-go --version', 'kimepop gui --port 0'],
    steps: [
      ['Install both CLIs', 'Use Node.js 20.19+, npm and Go 1.26+. Put the Go bin directory on your PATH and run the commands to start the visual builder.'],
      ['Choose Mixed services', 'Open the local URL from your terminal. In a new design, go to IAM → Service architecture → Examples. Choose Mixed services, then Open copy.'],
      ['Generate the project', 'Review the Go catalog, Node.js vendors and separate Go identity service. Select Generate project. The ZIP includes setup instructions and a folder for each service.']
    ]
  }
};

const inputs = Array.from(document.querySelectorAll('input[name="runtime"]'));
const group = document.querySelector('fieldset');
const picker = document.querySelector('.picker');
const trigger = picker.querySelector('button');
const choices = document.querySelector('#choices');
const code = document.querySelector('#commands');
const copy = document.querySelector('#copy-button');
const feedback = document.querySelector('#feedback');
const guide = document.querySelector('#guide');
const compact = matchMedia('(max-width: 480px), (max-width: 30em)');
let selected;
let timer;
let attempt = 0;

function resetCopy() {
  clearTimeout(timer);
  attempt++;
  copy.removeAttribute('aria-disabled');
  copy.querySelector('span').textContent = 'Copy';
  copy.querySelector('use').setAttribute('href', '#copy');
  feedback.textContent = '';
}

copy.addEventListener('click', async () => {
  if (copy.hasAttribute('aria-disabled')) return;
  resetCopy();
  const request = attempt;
  copy.setAttribute('aria-disabled', 'true');
  try {
    await navigator.clipboard.writeText(code.textContent);
    if (request !== attempt) return;
    copy.querySelector('span').textContent = 'Copied';
    copy.querySelector('use').setAttribute('href', '#check');
    feedback.textContent = 'Commands copied.';
    timer = setTimeout(resetCopy, 2500);
  } catch {
    if (request !== attempt) return;
    const range = document.createRange();
    range.selectNodeContents(code);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    feedback.textContent = 'Clipboard unavailable. Use your device’s Copy command on the selected text.';
  } finally {
    if (request === attempt) copy.removeAttribute('aria-disabled');
  }
});

function render(key) {
  const index = inputs.findIndex(input => input.value === key);
  if (index < 0 || selected === key) return;
  selected = key;
  resetCopy();
  const example = examples[key];
  inputs[index].checked = true;
  document.querySelector('#current').textContent = inputs[index].labels[0].textContent;
  Array.from(choices.children).forEach((option, i) => {
    option.setAttribute('aria-selected', i === index);
  });
  document.querySelector('#summary').textContent = example.summary;
  const steps = example.steps || [
    ['Install the CLI', example.install],
    ['Create your API', 'Run the remaining commands to create an item with a required name and a quantity. Keep this development server on localhost.'],
    ['Try a request', 'Open /docs on the local server. In Swagger UI, use GET /api/v1/items → Try it out → Execute to see the empty list.']
  ];
  document.querySelector('#steps').replaceChildren(...steps.map(([title, detail]) => {
    const step = document.createElement('li');
    const heading = document.createElement('h3');
    heading.textContent = title;
    step.append(heading, detail);
    return step;
  }));
  code.replaceChildren();
  example.commands.forEach((command, i) => {
    const line = document.createElement('span');
    for (const token of command.split(/(^(?:npm|go|cp|cd|kimepop-go|kimepop)\b|(?<=\s)--?\w+\b|'[^']+'|\w+=\w+)/g)) {
      const part = document.createElement('span');
      part.textContent = token;
      if (/^'/.test(token)) part.className = 'value';
      else if (/^-|^\w+=/.test(token)) part.className = 'flag';
      else if (/^\w+(-go)?$/.test(token)) part.className = 'cmd';
      line.append(part);
    }
    if (i) code.append('\n');
    code.append(line);
  });
  guide.href = example.guide[1];
  guide.querySelector('span').textContent = example.guide[0];
}

function closePicker(restoreFocus = false) {
  choices.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus();
}

function select(key) {
  render(key);
  history.replaceState(null, '', '#' + key);
  closePicker(!group.contains(document.activeElement));
}

function openPicker() {
  choices.hidden = false;
  choices.style.maxHeight = '';
  trigger.setAttribute('aria-expanded', 'true');
  const rect = trigger.getBoundingClientRect();
  const below = innerHeight - rect.bottom;
  const above = below < choices.scrollHeight + 12 && rect.top > below;
  choices.classList.toggle('above', above);
  choices.style.bottom = above ? (rect.height + 4 + 'px') : 'auto';
  choices.style.maxHeight = Math.max(44, (above ? rect.top : below) - 12) + 'px';
  choices.querySelector('[aria-selected=true]').focus();
}

inputs.forEach(input => {
  input.addEventListener('change', () => select(input.value));
  const option = document.createElement('div');
  option.setAttribute('role', 'option');
  option.tabIndex = -1;
  option.textContent = input.labels[0].textContent;
  option.addEventListener('click', () => select(input.value));
  choices.append(option);
});
trigger.addEventListener('click', () => choices.hidden ? openPicker() : closePicker());
picker.addEventListener('keydown', event => {
  const key = event.key;
  if (key === 'Escape' && !choices.hidden) {
    event.preventDefault();
    closePicker(true);
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
    event.preventDefault();
    if (choices.hidden) return openPicker();
    const options = Array.from(choices.children);
    const i = options.indexOf(document.activeElement);
    const next = { Home: 0, End: options.length - 1, ArrowDown: i + 1, ArrowUp: i - 1 };
    options[(next[key] + options.length) % options.length].focus();
  } else if (['Enter', ' '].includes(key) && event.target.parentElement === choices) {
    event.preventDefault();
    event.target.click();
  }
});
picker.addEventListener('focusout', event => {
  if (!picker.contains(event.relatedTarget)) closePicker();
});
document.addEventListener('pointerdown', event => {
  if (!picker.contains(event.target)) closePicker();
});

function layout() {
  const inside = group.contains(document.activeElement) || picker.contains(document.activeElement);
  closePicker();
  group.hidden = compact.matches;
  picker.hidden = !compact.matches;
  if (inside) (compact.matches ? trigger : group.querySelector(':checked')).focus();
}

function route() {
  const key = location.hash.slice(1);
  render(inputs.some(input => input.value === key) ? key : selected || 'node');
}
document.querySelector('.walkthrough').hidden = false;
route();
layout();
compact.addEventListener('change', layout);
window.addEventListener('hashchange', route);
window.addEventListener('pageshow', () => {
  group.querySelector('input[value="' + selected + '"]').checked = true;
});
for (const link of document.querySelectorAll('.hero a')) {
  link.addEventListener('click', event => {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) render(link.hash.slice(1));
  });
}
