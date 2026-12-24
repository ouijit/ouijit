/**
 * Centralized icon management using Phosphor icons with automatic DOM conversion.
 *
 * Usage: Just write `<i data-icon="icon-name"></i>` in HTML and icons are
 * automatically converted to SVGs when added to the DOM.
 */

import alignBottom from '@phosphor-icons/core/assets/regular/align-bottom.svg?raw';
import alignCenterHorizontal from '@phosphor-icons/core/assets/regular/align-center-horizontal.svg?raw';
import alignCenterVertical from '@phosphor-icons/core/assets/regular/align-center-vertical.svg?raw';
import alignLeft from '@phosphor-icons/core/assets/regular/align-left.svg?raw';
import alignRight from '@phosphor-icons/core/assets/regular/align-right.svg?raw';
import alignTop from '@phosphor-icons/core/assets/regular/align-top.svg?raw';
import archive from '@phosphor-icons/core/assets/regular/archive.svg?raw';
import arrowCounterClockwise from '@phosphor-icons/core/assets/regular/arrow-counter-clockwise.svg?raw';
import arrowDown from '@phosphor-icons/core/assets/regular/arrow-down.svg?raw';
import arrowLeft from '@phosphor-icons/core/assets/regular/arrow-left.svg?raw';
import arrowRight from '@phosphor-icons/core/assets/regular/arrow-right.svg?raw';
import arrowsClockwise from '@phosphor-icons/core/assets/regular/arrows-clockwise.svg?raw';
import arrowsIn from '@phosphor-icons/core/assets/regular/arrows-in.svg?raw';
import arrowsOut from '@phosphor-icons/core/assets/regular/arrows-out.svg?raw';
import arrowsOutLineHorizontal from '@phosphor-icons/core/assets/regular/arrows-out-line-horizontal.svg?raw';
import arrowsOutLineVertical from '@phosphor-icons/core/assets/regular/arrows-out-line-vertical.svg?raw';
import binoculars from '@phosphor-icons/core/assets/regular/binoculars.svg?raw';
import bug from '@phosphor-icons/core/assets/regular/bug.svg?raw';
import arrowElbowDownLeft from '@phosphor-icons/core/assets/regular/arrow-elbow-down-left.svg?raw';
import flowArrow from '@phosphor-icons/core/assets/regular/flow-arrow.svg?raw';
import caretDown from '@phosphor-icons/core/assets/regular/caret-down.svg?raw';
import command from '@phosphor-icons/core/assets/regular/command.svg?raw';
import control from '@phosphor-icons/core/assets/regular/control.svg?raw';
import dotsSixVertical from '@phosphor-icons/core/assets/regular/dots-six-vertical.svg?raw';
import dotsThree from '@phosphor-icons/core/assets/regular/dots-three.svg?raw';
import caretLeft from '@phosphor-icons/core/assets/regular/caret-left.svg?raw';
import caretRight from '@phosphor-icons/core/assets/regular/caret-right.svg?raw';
import cardsThree from '@phosphor-icons/core/assets/regular/cards-three.svg?raw';
import check from '@phosphor-icons/core/assets/regular/check.svg?raw';
import clipboardText from '@phosphor-icons/core/assets/regular/clipboard-text.svg?raw';
import code from '@phosphor-icons/core/assets/regular/code.svg?raw';
import copy from '@phosphor-icons/core/assets/regular/copy.svg?raw';
import cube from '@phosphor-icons/core/assets/regular/cube.svg?raw';
import download from '@phosphor-icons/core/assets/regular/download.svg?raw';
import file from '@phosphor-icons/core/assets/regular/file.svg?raw';
import fileDashed from '@phosphor-icons/core/assets/regular/file-dashed.svg?raw';
import fileImage from '@phosphor-icons/core/assets/regular/file-image.svg?raw';
import filePdf from '@phosphor-icons/core/assets/regular/file-pdf.svg?raw';
import fileMinus from '@phosphor-icons/core/assets/regular/file-minus.svg?raw';
import filePlus from '@phosphor-icons/core/assets/regular/file-plus.svg?raw';
import fileText from '@phosphor-icons/core/assets/regular/file-text.svg?raw';
import flame from '@phosphor-icons/core/assets/regular/flame.svg?raw';
import folderOpen from '@phosphor-icons/core/assets/regular/folder-open.svg?raw';
import folderPlus from '@phosphor-icons/core/assets/regular/folder-plus.svg?raw';
import gear from '@phosphor-icons/core/assets/regular/gear.svg?raw';
import globeSimple from '@phosphor-icons/core/assets/regular/globe-simple.svg?raw';
import gitBranch from '@phosphor-icons/core/assets/regular/git-branch.svg?raw';
import gitFork from '@phosphor-icons/core/assets/regular/git-fork.svg?raw';
import gridFour from '@phosphor-icons/core/assets/regular/grid-four.svg?raw';
import gitDiff from '@phosphor-icons/core/assets/regular/git-diff.svg?raw';
import gitMerge from '@phosphor-icons/core/assets/regular/git-merge.svg?raw';
import info from '@phosphor-icons/core/assets/regular/info.svg?raw';
import kanban from '@phosphor-icons/core/assets/regular/kanban.svg?raw';
import keyboard from '@phosphor-icons/core/assets/regular/keyboard.svg?raw';
import palette from '@phosphor-icons/core/assets/regular/palette.svg?raw';
import plugsConnected from '@phosphor-icons/core/assets/regular/plugs-connected.svg?raw';
import hardDrives from '@phosphor-icons/core/assets/regular/hard-drives.svg?raw';
import shieldSlash from '@phosphor-icons/core/assets/regular/shield-slash.svg?raw';
import arrowCircleUp from '@phosphor-icons/core/assets/regular/arrow-circle-up.svg?raw';
import slidersHorizontal from '@phosphor-icons/core/assets/regular/sliders-horizontal.svg?raw';
import listChecks from '@phosphor-icons/core/assets/regular/list-checks.svg?raw';
import aperture from '@phosphor-icons/core/assets/regular/aperture.svg?raw';
import magnifyingGlass from '@phosphor-icons/core/assets/regular/magnifying-glass.svg?raw';
import minus from '@phosphor-icons/core/assets/regular/minus.svg?raw';
import pencilSimple from '@phosphor-icons/core/assets/regular/pencil-simple.svg?raw';
import lightning from '@phosphor-icons/core/assets/regular/lightning.svg?raw';
import pause from '@phosphor-icons/core/assets/regular/pause.svg?raw';
import play from '@phosphor-icons/core/assets/regular/play.svg?raw';
import plus from '@phosphor-icons/core/assets/regular/plus.svg?raw';
import question from '@phosphor-icons/core/assets/regular/question.svg?raw';
import rocket from '@phosphor-icons/core/assets/regular/rocket.svg?raw';
import sidebarSimple from '@phosphor-icons/core/assets/regular/sidebar-simple.svg?raw';
import splitHorizontal from '@phosphor-icons/core/assets/regular/split-horizontal.svg?raw';
import squareSplitHorizontal from '@phosphor-icons/core/assets/regular/square-split-horizontal.svg?raw';
import star from '@phosphor-icons/core/assets/regular/star.svg?raw';
import tag from '@phosphor-icons/core/assets/regular/tag.svg?raw';
import terminal from '@phosphor-icons/core/assets/regular/terminal.svg?raw';
import moon from '@phosphor-icons/core/assets/regular/moon.svg?raw';
import terminalWindow from '@phosphor-icons/core/assets/regular/terminal-window.svg?raw';
import trash from '@phosphor-icons/core/assets/regular/trash.svg?raw';
import treeStructure from '@phosphor-icons/core/assets/regular/tree-structure.svg?raw';
import upload from '@phosphor-icons/core/assets/regular/upload.svg?raw';
import webhooksLogo from '@phosphor-icons/core/assets/regular/webhooks-logo.svg?raw';
// Filled, unlike everything else here: the mark is a brand, and the outline
// variant loses the octocat at the size a badge renders it.
import githubLogo from '@phosphor-icons/core/assets/fill/github-logo-fill.svg?raw';
import x from '@phosphor-icons/core/assets/regular/x.svg?raw';
import log from 'electron-log/renderer';
import arrowSquareOut from '@phosphor-icons/core/assets/regular/arrow-square-out.svg?raw';
import checkCircle from '@phosphor-icons/core/assets/regular/check-circle.svg?raw';
import circle from '@phosphor-icons/core/assets/regular/circle.svg?raw';
import circleDashed from '@phosphor-icons/core/assets/regular/circle-dashed.svg?raw';
import userCircle from '@phosphor-icons/core/assets/regular/user-circle.svg?raw';
import users from '@phosphor-icons/core/assets/regular/users.svg?raw';
import usersThree from '@phosphor-icons/core/assets/regular/users-three.svg?raw';
import circleHalf from '@phosphor-icons/core/assets/regular/circle-half.svg?raw';
import warningCircle from '@phosphor-icons/core/assets/regular/warning-circle.svg?raw';
import prohibit from '@phosphor-icons/core/assets/regular/prohibit.svg?raw';
import flag from '@phosphor-icons/core/assets/regular/flag.svg?raw';
import repeat from '@phosphor-icons/core/assets/regular/repeat.svg?raw';
import ruler from '@phosphor-icons/core/assets/regular/ruler.svg?raw';
import arrowUp from '@phosphor-icons/core/assets/regular/arrow-up.svg?raw';
import chatCircle from '@phosphor-icons/core/assets/regular/chat-circle.svg?raw';
import clock from '@phosphor-icons/core/assets/regular/clock.svg?raw';
import gitCommit from '@phosphor-icons/core/assets/regular/git-commit.svg?raw';
import gitPullRequest from '@phosphor-icons/core/assets/regular/git-pull-request.svg?raw';
import minusCircle from '@phosphor-icons/core/assets/regular/minus-circle.svg?raw';
import warning from '@phosphor-icons/core/assets/regular/warning.svg?raw';
import xCircle from '@phosphor-icons/core/assets/regular/x-circle.svg?raw';
import stop from '@phosphor-icons/core/assets/regular/stop.svg?raw';
import paperclip from '@phosphor-icons/core/assets/regular/paperclip.svg?raw';
import brain from '@phosphor-icons/core/assets/regular/brain.svg?raw';
import arrowBendUpLeft from '@phosphor-icons/core/assets/regular/arrow-bend-up-left.svg?raw';
import clockCounterClockwise from '@phosphor-icons/core/assets/regular/clock-counter-clockwise.svg?raw';
import shieldCheck from '@phosphor-icons/core/assets/regular/shield-check.svg?raw';
import key from '@phosphor-icons/core/assets/regular/key.svg?raw';
import desktop from '@phosphor-icons/core/assets/regular/desktop.svg?raw';
import stack from '@phosphor-icons/core/assets/regular/stack.svg?raw';
import listBullets from '@phosphor-icons/core/assets/regular/list-bullets.svg?raw';
import eye from '@phosphor-icons/core/assets/regular/eye.svg?raw';
import laptop from '@phosphor-icons/core/assets/regular/laptop.svg?raw';
import house from '@phosphor-icons/core/assets/regular/house.svg?raw';
import folder from '@phosphor-icons/core/assets/regular/folder.svg?raw';
import caretUpDown from '@phosphor-icons/core/assets/regular/caret-up-down.svg?raw';
import arrowElbowDownRight from '@phosphor-icons/core/assets/regular/arrow-elbow-down-right.svg?raw';
import wifiSlash from '@phosphor-icons/core/assets/regular/wifi-slash.svg?raw';
import cloudSlash from '@phosphor-icons/core/assets/regular/cloud-slash.svg?raw';
import folderSimple from '@phosphor-icons/core/assets/regular/folder-simple.svg?raw';
import tray from '@phosphor-icons/core/assets/regular/tray.svg?raw';
import notePencil from '@phosphor-icons/core/assets/regular/note-pencil.svg?raw';

const iconsLog = log.scope('icons');

// Map of icon names (kebab-case) to SVG strings
export const iconMap: Record<string, string> = {
  'align-bottom': alignBottom,
  'align-center-horizontal': alignCenterHorizontal,
  'align-center-vertical': alignCenterVertical,
  'align-left': alignLeft,
  'align-right': alignRight,
  'align-top': alignTop,
  archive: archive,
  'arrow-counter-clockwise': arrowCounterClockwise,
  'arrow-down': arrowDown,
  'arrow-left': arrowLeft,
  'arrow-elbow-down-right': arrowElbowDownRight,
  'arrow-right': arrowRight,
  'arrows-clockwise': arrowsClockwise,
  'arrows-in': arrowsIn,
  'arrows-out': arrowsOut,
  'arrows-out-line-horizontal': arrowsOutLineHorizontal,
  'arrows-out-line-vertical': arrowsOutLineVertical,
  binoculars: binoculars,
  bug: bug,
  'arrow-elbow-down-left': arrowElbowDownLeft,
  'flow-arrow': flowArrow,
  'caret-down': caretDown,
  'caret-up-down': caretUpDown,
  command: command,
  control: control,
  'dots-six-vertical': dotsSixVertical,
  'dots-three': dotsThree,
  'caret-left': caretLeft,
  'caret-right': caretRight,
  'cards-three': cardsThree,
  check: check,
  'clipboard-text': clipboardText,
  code: code,
  copy: copy,
  lightning: lightning,
  pause: pause,
  cube: cube,
  download: download,
  file: file,
  'file-dashed': fileDashed,
  'file-image': fileImage,
  'file-pdf': filePdf,
  'file-minus': fileMinus,
  'file-plus': filePlus,
  'file-text': fileText,
  flame: flame,
  folder: folder,
  'folder-open': folderOpen,
  'folder-plus': folderPlus,
  gear: gear,
  'globe-simple': globeSimple,
  'git-branch': gitBranch,
  'git-diff': gitDiff,
  'git-fork': gitFork,
  'grid-four': gridFour,
  'git-merge': gitMerge,
  info: info,
  kanban: kanban,
  keyboard: keyboard,
  palette: palette,
  'plugs-connected': plugsConnected,
  'hard-drives': hardDrives,
  house: house,
  'shield-slash': shieldSlash,
  'arrow-circle-up': arrowCircleUp,
  'sliders-horizontal': slidersHorizontal,
  'list-checks': listChecks,
  aperture: aperture,
  'magnifying-glass': magnifyingGlass,
  minus: minus,
  'pencil-simple': pencilSimple,
  play: play,
  laptop: laptop,
  plus: plus,
  prohibit: prohibit,
  question: question,
  rocket: rocket,
  'sidebar-simple': sidebarSimple,
  'split-horizontal': splitHorizontal,
  'square-split-horizontal': squareSplitHorizontal,
  star: star,
  tag: tag,
  terminal: terminal,
  'terminal-window': terminalWindow,
  moon: moon,
  trash: trash,
  'tree-structure': treeStructure,
  upload: upload,
  'webhooks-logo': webhooksLogo,
  'github-logo': githubLogo,
  x: x,
  'arrow-square-out': arrowSquareOut,
  'check-circle': checkCircle,
  circle: circle,
  'circle-dashed': circleDashed,
  'circle-half': circleHalf,
  'warning-circle': warningCircle,
  'user-circle': userCircle,
  users: users,
  'users-three': usersThree,
  flag: flag,
  repeat: repeat,
  ruler: ruler,
  'arrow-up': arrowUp,
  'chat-circle': chatCircle,
  clock: clock,
  'git-commit': gitCommit,
  'git-pull-request': gitPullRequest,
  'minus-circle': minusCircle,
  warning: warning,
  'x-circle': xCircle,
  stop: stop,
  paperclip: paperclip,
  brain: brain,
  'arrow-bend-up-left': arrowBendUpLeft,
  'clock-counter-clockwise': clockCounterClockwise,
  'shield-check': shieldCheck,
  key: key,
  desktop: desktop,
  stack: stack,
  'list-bullets': listBullets,
  eye: eye,
  'wifi-slash': wifiSlash,
  'cloud-slash': cloudSlash,
  'folder-simple': folderSimple,
  tray: tray,
  'note-pencil': notePencil,
};

/**
 * Convert an <i data-icon="icon-name"> element to an SVG
 */
function convertIcon(element: Element): void {
  const iconName = element.getAttribute('data-icon');
  if (!iconName) return;

  const svgString = iconMap[iconName];
  if (!svgString) {
    iconsLog.warn('unknown icon', { name: iconName });
    return;
  }

  const template = document.createElement('template');
  template.innerHTML = svgString.trim();
  const svg = template.content.firstElementChild as SVGElement;
  if (!svg) return;

  svg.setAttribute('width', '24');
  svg.setAttribute('height', '24');

  // Copy over classes from the original element
  if (element.className) {
    svg.classList.add(...element.classList);
  }

  // Copy the data-icon attribute for identification
  svg.setAttribute('data-icon', iconName);

  // Replace the placeholder with the SVG
  element.replaceWith(svg);
}

/**
 * Convert all icon placeholders within an element
 */
export function convertIconsIn(root: Element | Document): void {
  const placeholders = root.querySelectorAll('i[data-icon]');
  for (const el of placeholders) {
    convertIcon(el);
  }
}

let observer: MutationObserver | null = null;

/**
 * Initialize automatic icon conversion.
 * Call this once at app startup.
 */
export function initIcons(): void {
  if (observer) return; // Already initialized

  // Convert any existing icons
  convertIconsIn(document);

  // Watch for new icons added to the DOM
  observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node instanceof Element) {
          // Check if the node itself is an icon placeholder
          if (node.matches('i[data-icon]')) {
            convertIcon(node);
          }
          // Check for icon placeholders within the node
          convertIconsIn(node);
        }
      }
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });
}
