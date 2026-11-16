import { ReactiveVar } from 'meteor/reactive-var';
import { Tracker } from 'meteor/tracker';

const BANNER_DISMISSED_KEY = 'phamerator_v3_banner_dismissed';

function isBannerDismissed() {
  try {
    return window.sessionStorage.getItem(BANNER_DISMISSED_KEY) === 'true';
  } catch (e) {
    return false;
  }
}

function setBannerDismissed() {
  try {
    window.sessionStorage.setItem(BANNER_DISMISSED_KEY, 'true');
  } catch (e) {
    // Ignore storage errors (e.g., private browsing restrictions)
  }
}

function updateHeaderHeight() {
  const fixedTop = document.querySelector('.fixed-top');
  if (fixedTop) {
    document.documentElement.style.setProperty('--header-height', `${fixedTop.offsetHeight}px`);
  }
}

Template.notificationBanner.onCreated(function () {
  this.dismissed = new ReactiveVar(isBannerDismissed());
});

Template.notificationBanner.onRendered(function () {
  updateHeaderHeight();

  const fixedTop = document.querySelector('.fixed-top');
  if (fixedTop && typeof ResizeObserver !== 'undefined') {
    this.resizeObserver = new ResizeObserver(updateHeaderHeight);
    this.resizeObserver.observe(fixedTop);
  } else {
    this.onResize = updateHeaderHeight;
    window.addEventListener('resize', this.onResize);
  }
});

Template.notificationBanner.onDestroyed(function () {
  if (this.resizeObserver) {
    this.resizeObserver.disconnect();
  }
  if (this.onResize) {
    window.removeEventListener('resize', this.onResize);
  }
  document.documentElement.style.removeProperty('--header-height');
});

Template.notificationBanner.helpers({
  isDismissed() {
    return Template.instance().dismissed.get();
  },
});

Template.notificationBanner.events({
  'click .banner-dismiss-btn'(event, template) {
    event.preventDefault();
    setBannerDismissed();
    template.dismissed.set(true);
    Tracker.afterFlush(updateHeaderHeight);
  },
});
