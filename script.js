const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Dive: the background goes from the surface to the seabed as the page is scrolled.
// It never moves faster than the page itself.
const sea = document.querySelector(".sea img");
function dive() {
  const scrollable = document.documentElement.scrollHeight - innerHeight;
  const room = Math.min(sea.offsetHeight - innerHeight, scrollable);
  const progress = scrollable > 0 ? Math.min(Math.max(scrollY / scrollable, 0), 1) : 0;
  sea.style.transform = `translate3d(0, ${-Math.max(room, 0) * progress}px, 0)`;
}
if (!calm) {
  addEventListener("scroll", () => requestAnimationFrame(dive), { passive: true });
  addEventListener("resize", dive);
  addEventListener("load", dive);
  dive();
}

// Draw the route arrows when they come into view.
const legs = document.querySelectorAll(".leg");
if (!calm && legs.length && "IntersectionObserver" in window) {
  const watcher = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) {
      e.target.classList.add("drawn");
      watcher.unobserve(e.target);
    }
  }, { threshold: 0.4 });
  legs.forEach((leg) => { leg.classList.add("will-draw"); watcher.observe(leg); });
}
