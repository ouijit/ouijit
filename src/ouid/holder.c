/*
 * ouijit-holder: owns one terminal's PTY and is its program's parent, so ouid
 * can restart or update without ending the program.
 *
 *   ouijit-holder <socket> <cols> <rows> <cwd> -- <file> [args...]
 *
 * The environment it is started with is the program's, and its stdin is its
 * token, TOKEN_BYTES long: argv and the environment are where another process
 * could read it. It listens on <socket>, and talks to the newest client whose
 * first frame is a HELLO with that token. Frames are [kind u8][len u32 LE][payload].
 *
 *   client -> holder: HELLO 1 (the token), INPUT 3 (bytes), RESIZE 4 (u16 cols, u16 rows LE),
 *                     SIGNAL 5 (i32 LE, to the program's process group), RELEASE 6 (end
 *                     the terminal: hang up, then after HANGUP_MS kill)
 *   holder -> client: WELCOME 101 (JSON), TAIL 102 (the last TAIL_BYTES of output),
 *                     OUTPUT 103, EXITED 106 (JSON)
 *
 * Output is always read into the tail, whether or not a client is attached.
 * Toward a client it is queued; above HIGH queued bytes the holder stops
 * reading the PTY, so a client that stops reading slows this program alone
 * rather than freezing the holder or losing output.
 */

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <spawn.h>
#include <util.h>
#else
#include <pty.h>
#endif

#define VERSION 1
#define TAIL_BYTES (1024 * 1024)
#define HIGH (64 * 1024)
#define LOW (32 * 1024)
#define READ_CHUNK 8192
#define MAX_FRAME (16 * 1024 * 1024)
/* Output still in the PTY when the program exits is read for this long before EXITED. */
#define EXIT_DRAIN_MS 200
/* An exited terminal nobody comes back for is given up on after this long. */
#define ORPHAN_MS (24LL * 60 * 60 * 1000)
#define SOCKET_CHECK_MS 1000
#define TOKEN_BYTES 64
#define HELLO_BYTES (5 + TOKEN_BYTES)
#define MAX_CALLERS 8
/* A program told its terminal is closing has this long to end before it is killed. */
#define HANGUP_MS 3000
/* For a killed one to be reaped; one stuck in the kernel is left to it. */
#define KILL_MS 1000
/* An ouid gives up on a holder it is starting well before this, so one never attached to has lost its ouid. */
#define UNCLAIMED_MS 60000

enum { HELLO = 1, INPUT = 3, RESIZE = 4, SIGNAL_ = 5, RELEASE = 6 };
enum { WELCOME = 101, TAIL = 102, OUTPUT = 103, EXITED = 106 };

static char tail[TAIL_BYTES];
static size_t tail_start, tail_len;
static unsigned long long offset;

static int master = -1, listener = -1, client = -1;
static pid_t child;
static char token[TOKEN_BYTES];
/* Connected, and yet to show the token; oldest first. */
static struct caller {
  int fd;
  size_t len;
  char hello[HELLO_BYTES];
} callers[MAX_CALLERS];
static int caller_count;
static int cols, rows;
static int exited, exit_code = -1, exit_signal;
static long long exited_at, released_at, hung_up_at, killed_at;
static int claimed;
static volatile sig_atomic_t terminated;
static int master_done, paused;
static const char *socket_path;
static dev_t socket_dev;
static ino_t socket_ino;

static char *outq;
static size_t outq_len, outq_cap;
static char inbuf[64 * 1024 + 8];
static size_t inbuf_len;
static char *frame;
static size_t frame_cap;

static int sigpipe_fds[2];

static long long now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static void on_sigchld(int sig) {
  (void)sig;
  int saved = errno;
  ssize_t ignored = write(sigpipe_fds[1], "c", 1);
  (void)ignored;
  errno = saved;
}

static void on_sigterm(int sig) {
  terminated = 1;
  on_sigchld(sig);
}

static void tail_push(const char *data, size_t n) {
  offset += n;
  if (n > TAIL_BYTES) {
    data += n - TAIL_BYTES;
    n = TAIL_BYTES;
  }
  size_t end = (tail_start + tail_len) % TAIL_BYTES;
  size_t first = TAIL_BYTES - end < n ? TAIL_BYTES - end : n;
  memcpy(tail + end, data, first);
  memcpy(tail, data + first, n - first);
  size_t over = tail_len + n > TAIL_BYTES ? tail_len + n - TAIL_BYTES : 0;
  tail_len += n - over;
  tail_start = (tail_start + over) % TAIL_BYTES;
}

static void queue(int kind, const char *payload, size_t len) {
  if (client < 0) return;
  size_t need = outq_len + 5 + len;
  if (need > outq_cap) {
    size_t cap = outq_cap ? outq_cap : 65536;
    while (cap < need) cap *= 2;
    char *grown = realloc(outq, cap);
    if (!grown) {
      perror("realloc");
      exit(1);
    }
    outq = grown;
    outq_cap = cap;
  }
  outq[outq_len] = (char)kind;
  uint32_t le = (uint32_t)len;
  for (int i = 0; i < 4; i++) outq[outq_len + 1 + i] = (char)((le >> (8 * i)) & 0xff);
  if (len) memcpy(outq + outq_len + 5, payload, len);
  outq_len = need;
}

static void drop_client(void) {
  if (client >= 0) close(client);
  client = -1;
  outq_len = 0;
  inbuf_len = 0;
  paused = 0;
}

static void flush_client(void) {
  while (client >= 0 && outq_len > 0) {
    ssize_t n = write(client, outq, outq_len);
    if (n > 0) {
      memmove(outq, outq + n, outq_len - (size_t)n);
      outq_len -= (size_t)n;
    } else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      break;
    } else if (n < 0 && errno == EINTR) {
      continue;
    } else {
      drop_client();
    }
  }
  if (paused && outq_len <= LOW) paused = 0;
}

static void send_exited(void) {
  char json[128];
  int n = snprintf(json, sizeof json, "{\"code\":%d,\"signal\":%d}", exit_code, exit_signal);
  queue(EXITED, json, (size_t)n);
}

static void welcome(void) {
  char json[256];
  int n = snprintf(json, sizeof json,
                   "{\"version\":%d,\"pid\":%d,\"cols\":%d,\"rows\":%d,\"offset\":%llu,\"exited\":%s,\"code\":%d,"
                   "\"signal\":%d}",
                   VERSION, (int)child, cols, rows, offset, exited ? "true" : "false", exit_code, exit_signal);
  queue(WELCOME, json, (size_t)n);
  size_t first = TAIL_BYTES - tail_start;
  if (first > tail_len) first = tail_len;
  /* One frame, so the tail arrives whole even when the ring wraps. */
  if (frame_cap < tail_len) {
    free(frame);
    frame_cap = tail_len;
    frame = malloc(frame_cap ? frame_cap : 1);
  }
  memcpy(frame, tail + tail_start, first);
  memcpy(frame + first, tail, tail_len - first);
  queue(TAIL, frame, tail_len);
  if (exited) send_exited();
}

static void signal_group(int sig) {
  if (child <= 0) return;
  if (killpg(child, sig) < 0) kill(child, sig);
  pid_t fg = master >= 0 ? tcgetpgrp(master) : -1;
  if (fg > 0 && fg != child) killpg(fg, sig);
}

/*
 * The socket is the only way back to this terminal: once it is deleted, or
 * another holder's takes its path, no ouid can ever attach again, so the
 * terminal ends rather than running unseen forever.
 */
static int socket_gone(void) {
  struct stat st;
  if (stat(socket_path, &st) < 0) return errno == ENOENT || errno == ENOTDIR;
  return st.st_dev != socket_dev || st.st_ino != socket_ino;
}

static void leave(void) {
  if (socket_path) unlink(socket_path);
  socket_path = NULL;
  exit(0);
}

/*
 * Hang up on the program, and stay its parent until it has gone. Leaving at
 * once would close the terminal on one that ignores SIGHUP, or that macOS then
 * blocks for good in open("/dev/tty"), as it does nono.
 */
static void hang_up(void) {
  if (hung_up_at) return;
  if (exited_at) leave();
  hung_up_at = now_ms();
  drop_client();
  while (caller_count > 0) close(callers[--caller_count].fd);
  close(listener);
  listener = -1;
  if (socket_path) unlink(socket_path);
  socket_path = NULL;
  signal_group(SIGHUP);
  signal_group(SIGCONT);
}

static void handle_frame(int kind, const char *payload, size_t len) {
  switch (kind) {
    case HELLO:
      break;
    case INPUT:
      if (master >= 0 && !exited) {
        size_t done = 0;
        while (done < len) {
          ssize_t n = write(master, payload + done, len - done);
          if (n > 0) done += (size_t)n;
          else if (n < 0 && errno == EINTR) continue;
          else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            struct pollfd p = {master, POLLOUT, 0};
            poll(&p, 1, 100);
          } else break;
        }
      }
      break;
    case RESIZE:
      if (len >= 4 && master >= 0) {
        cols = (unsigned char)payload[0] | ((unsigned char)payload[1] << 8);
        rows = (unsigned char)payload[2] | ((unsigned char)payload[3] << 8);
        struct winsize ws = {(unsigned short)rows, (unsigned short)cols, 0, 0};
        ioctl(master, TIOCSWINSZ, &ws);
      }
      break;
    case SIGNAL_:
      if (len >= 4 && !exited) {
        int32_t sig = (int32_t)((unsigned char)payload[0] | ((unsigned char)payload[1] << 8) |
                                ((unsigned char)payload[2] << 16) | ((uint32_t)(unsigned char)payload[3] << 24));
        signal_group(sig);
      }
      break;
    case RELEASE:
      released_at = now_ms();
      break;
  }
}

static void read_client(void) {
  for (;;) {
    if (inbuf_len == sizeof inbuf) {
      /* A frame larger than the buffer: read it whole into `frame`. */
      break;
    }
    ssize_t n = read(client, inbuf + inbuf_len, sizeof inbuf - inbuf_len);
    if (n == 0) {
      drop_client();
      return;
    }
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno != EAGAIN && errno != EWOULDBLOCK) drop_client();
      break;
    }
    inbuf_len += (size_t)n;
    size_t at = 0;
    while (inbuf_len - at >= 5) {
      uint32_t len = (uint32_t)(unsigned char)inbuf[at + 1] | ((uint32_t)(unsigned char)inbuf[at + 2] << 8) |
                     ((uint32_t)(unsigned char)inbuf[at + 3] << 16) | ((uint32_t)(unsigned char)inbuf[at + 4] << 24);
      if (len > sizeof inbuf - 5) {
        drop_client();
        return;
      }
      if (inbuf_len - at - 5 < len) break;
      handle_frame(inbuf[at], inbuf + at + 5, len);
      if (client < 0) return;
      at += 5 + len;
    }
    memmove(inbuf, inbuf + at, inbuf_len - at);
    inbuf_len -= at;
  }
}

static void forget_caller(int i) {
  caller_count--;
  memmove(callers + i, callers + i + 1, (size_t)(caller_count - i) * sizeof callers[0]);
}

static int shows_token(const struct caller *caller) {
  static const char header[5] = {HELLO, TOKEN_BYTES, 0, 0, 0};
  unsigned char differs = 0;
  for (int i = 0; i < TOKEN_BYTES; i++) differs |= (unsigned char)(caller->hello[5 + i] ^ token[i]);
  return memcmp(caller->hello, header, sizeof header) == 0 && !differs;
}

static void read_caller(int i) {
  struct caller *caller = &callers[i];
  ssize_t n = read(caller->fd, caller->hello + caller->len, HELLO_BYTES - caller->len);
  if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) return;
  if (n > 0) {
    caller->len += (size_t)n;
    if (caller->len < HELLO_BYTES) return;
  }
  int fd = caller->fd;
  int trusted = n > 0 && shows_token(caller);
  forget_caller(i);
  if (!trusted || terminated) {
    close(fd);
    return;
  }
  drop_client();
  claimed = 1;
  client = fd;
  welcome();
}

static void accept_caller(void) {
  int fd = accept(listener, NULL, NULL);
  if (fd < 0) return;
  fcntl(fd, F_SETFD, FD_CLOEXEC);
  fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
#ifdef SO_NOSIGPIPE
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#endif
  if (caller_count == MAX_CALLERS) {
    close(callers[0].fd);
    forget_caller(0);
  }
  callers[caller_count++] = (struct caller){.fd = fd};
}

static void read_master(void) {
  char buf[READ_CHUNK];
  ssize_t n = read(master, buf, sizeof buf);
  if (n > 0) {
    tail_push(buf, (size_t)n);
    if (!exited) queue(OUTPUT, buf, (size_t)n);
    if (outq_len > HIGH) paused = 1;
  } else if (n == 0 || (n < 0 && errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK)) {
    master_done = 1;
  }
}

static void reap(void) {
  int status;
  pid_t got;
  while ((got = waitpid(-1, &status, WNOHANG)) > 0) {
    if (got != child || exited_at) continue;
    if (WIFEXITED(status)) exit_code = WEXITSTATUS(status);
    else if (WIFSIGNALED(status)) exit_signal = WTERMSIG(status);
    exited_at = now_ms();
  }
}

static int read_token(void) {
  size_t have = 0;
  while (have < TOKEN_BYTES) {
    ssize_t n = read(0, token + have, TOKEN_BYTES - have);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return 0;
    have += (size_t)n;
  }
  int null = open("/dev/null", O_RDONLY);
  if (null < 0) return 0;
  dup2(null, 0);
  if (null != 0) close(null);
  return 1;
}

static int listen_on(const char *path) {
  struct sockaddr_un addr;
  if (strlen(path) >= sizeof addr.sun_path) {
    fprintf(stderr, "socket path too long\n");
    return -1;
  }
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  memset(&addr, 0, sizeof addr);
  addr.sun_family = AF_UNIX;
  strcpy(addr.sun_path, path);
  mode_t old = umask(077);
  int bound = bind(fd, (struct sockaddr *)&addr, sizeof addr);
  umask(old);
  if (bound < 0 || listen(fd, 4) < 0) {
    close(fd);
    return -1;
  }
  fcntl(fd, F_SETFD, FD_CLOEXEC);
  fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
  return fd;
}

#if defined(__APPLE__)
extern char **environ;
int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *attrs, int disclaim) __attribute__((weak_import));

/*
 * macOS holds the process that started a program responsible for it, by pid.
 * The holder takes that on itself by starting over in its own place, so its
 * terminals keep a privacy subject when the ouid that started them exits. Run
 * from Ouijit.app and signed as it, it is named Ouijit Server and shares its grants.
 */
static void disclaim(char **argv) {
  if (getenv("OUIJIT_HOLDER_DISCLAIMED")) {
    unsetenv("OUIJIT_HOLDER_DISCLAIMED");
    return;
  }
  if (!responsibility_spawnattrs_setdisclaim) return;
  posix_spawnattr_t attr;
  if (posix_spawnattr_init(&attr) != 0) return;
  posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETEXEC);
  responsibility_spawnattrs_setdisclaim(&attr, 1);
  setenv("OUIJIT_HOLDER_DISCLAIMED", "1", 1);
  posix_spawn(NULL, argv[0], NULL, &attr, argv, environ);
  unsetenv("OUIJIT_HOLDER_DISCLAIMED");
  posix_spawnattr_destroy(&attr);
}
#endif

int main(int argc, char **argv) {
#if defined(__APPLE__)
  if (argc >= 7) disclaim(argv);
#endif
  if (argc >= 2 && strcmp(argv[1], "--version") == 0) {
    printf("%d\n", VERSION);
    return 0;
  }
  if (argc < 7 || strcmp(argv[5], "--") != 0) {
    fprintf(stderr, "usage: %s <socket> <cols> <rows> <cwd> -- <file> [args...]\n", argv[0]);
    return 2;
  }
  socket_path = argv[1];
  cols = atoi(argv[2]);
  rows = atoi(argv[3]);
  const char *cwd = argv[4];
  char **program = argv + 6;

  if (!read_token()) {
    fprintf(stderr, "no token on stdin\n");
    return 2;
  }

  signal(SIGPIPE, SIG_IGN);
  signal(SIGHUP, SIG_IGN);
  if (pipe(sigpipe_fds) < 0) return 1;
  for (int i = 0; i < 2; i++) {
    fcntl(sigpipe_fds[i], F_SETFD, FD_CLOEXEC);
    fcntl(sigpipe_fds[i], F_SETFL, fcntl(sigpipe_fds[i], F_GETFL) | O_NONBLOCK);
  }
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_sigchld;
  sa.sa_flags = SA_RESTART | SA_NOCLDSTOP;
  sigaction(SIGCHLD, &sa, NULL);
  sa.sa_handler = on_sigterm;
  sigaction(SIGTERM, &sa, NULL);

  listener = listen_on(socket_path);
  if (listener < 0) {
    perror("listen");
    return 1;
  }
  struct stat bound;
  if (stat(socket_path, &bound) == 0) {
    socket_dev = bound.st_dev;
    socket_ino = bound.st_ino;
  }

  struct winsize ws = {(unsigned short)rows, (unsigned short)cols, 0, 0};
  child = forkpty(&master, NULL, NULL, &ws);
  if (child < 0) {
    perror("forkpty");
    unlink(socket_path);
    return 1;
  }
  if (child == 0) {
    signal(SIGPIPE, SIG_DFL);
    signal(SIGHUP, SIG_DFL);
    signal(SIGCHLD, SIG_DFL);
    signal(SIGTERM, SIG_DFL);
    if (chdir(cwd) < 0) {
      /* The program decides what a missing directory means; most shells start in $HOME. */
    }
    execvp(program[0], program);
    fprintf(stderr, "ouijit: cannot run %s: %s\r\n", program[0], strerror(errno));
    _exit(127);
  }
  fcntl(master, F_SETFD, FD_CLOEXEC);
  fcntl(master, F_SETFL, fcntl(master, F_GETFL) | O_NONBLOCK);

  long long next_socket_check = 0, started_at = now_ms();
  /* A test's terminals go with the process that runs the test, however it ends. */
  const char *owned_by = getenv("OUIJIT_E2E_OWNER");
  pid_t owner = owned_by ? (pid_t)atoi(owned_by) : 0;
  for (;;) {
    struct pollfd fds[4 + MAX_CALLERS];
    int n = 0, i_listener, i_client = -1, i_master = -1, i_sig, i_callers, polled = caller_count;
    fds[n] = (struct pollfd){listener, POLLIN, 0};
    i_listener = n++;
    fds[n] = (struct pollfd){sigpipe_fds[0], POLLIN, 0};
    i_sig = n++;
    if (client >= 0) {
      fds[n] = (struct pollfd){client, (short)(POLLIN | (outq_len ? POLLOUT : 0)), 0};
      i_client = n++;
    }
    if (!master_done && !paused) {
      fds[n] = (struct pollfd){master, POLLIN, 0};
      i_master = n++;
    }
    i_callers = n;
    for (int i = 0; i < polled; i++) fds[n++] = (struct pollfd){callers[i].fd, POLLIN, 0};

    int timeout = -1;
    long long now = now_ms();
    if (exited_at && !exited) timeout = 20;
    if (exited) {
      long long gone = now - (released_at ? released_at : exited_at);
      if (released_at && outq_len == 0) leave();
      if (!released_at && client < 0 && gone > ORPHAN_MS) leave();
      timeout = 1000;
    }
    int owner_gone = owner > 0 && kill(owner, 0) < 0 && errno == ESRCH;
    int unclaimed = !claimed && now - started_at > UNCLAIMED_MS;
    if (terminated || owner_gone || unclaimed || (released_at && !exited)) hang_up();
    if (hung_up_at) {
      if (exited_at) leave();
      if (killed_at && now - killed_at >= KILL_MS) leave();
      if (!killed_at && now - hung_up_at >= HANGUP_MS) {
        signal_group(SIGKILL);
        killed_at = now;
      }
      timeout = 100;
    } else if (client < 0) {
      if (now >= next_socket_check) {
        next_socket_check = now + SOCKET_CHECK_MS;
        if (socket_gone()) {
          /* A path another holder took is not this one's to unlink. */
          socket_path = NULL;
          hang_up();
        }
      }
      if (timeout < 0 || timeout > SOCKET_CHECK_MS) timeout = SOCKET_CHECK_MS;
    }

    if (owner > 0 && (timeout < 0 || timeout > SOCKET_CHECK_MS)) timeout = SOCKET_CHECK_MS;

    if (poll(fds, (nfds_t)n, timeout) < 0 && errno != EINTR) break;

    if (fds[i_sig].revents) {
      char drain[64];
      while (read(sigpipe_fds[0], drain, sizeof drain) > 0) {
      }
      reap();
    }
    if (i_master >= 0 && fds[i_master].revents) read_master();
    if (i_client >= 0 && client >= 0 && (fds[i_client].revents & (POLLIN | POLLHUP | POLLERR))) read_client();
    /* Last to first, so one leaving the list moves none still to be read. */
    for (int i = polled - 1; i >= 0; i--)
      if (i < caller_count && fds[i_callers + i].revents) read_caller(i);
    if (fds[i_listener].revents & POLLIN) accept_caller();
    if (client >= 0 && outq_len) flush_client();

    if (exited_at && !exited) {
      int drained = master_done || now_ms() - exited_at >= EXIT_DRAIN_MS;
      if (drained && !paused) {
        exited = 1;
        send_exited();
        flush_client();
      }
    }
  }
  return 1;
}
