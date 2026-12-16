// macOS only. launchd supervises this pair as a unit, without KeepAlive.
// No user-controlled program, state, config, or socket paths.
#include <errno.h>
#include <fcntl.h>
#include <fts.h>
#include <limits.h>
#include <pwd.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

#define BASE "/Library/AndreaPilot"
#define RELEASE BASE "/release"
#define STATE BASE "/state"
#define CANARY STATE "/empty-canary"
#define NODE RELEASE "/bin/node"
#ifdef PAIR_FIXTURE
#define SELF "./pair-test"
#else
#define SELF BASE "/pair"
#endif

static volatile sig_atomic_t stopping;
static void stop(int sig) {
  (void)sig;
  stopping = 1;
}
static void require(bool ok) {
  if (!ok)
    _exit(70);
}
static char *const clean[] = {"PATH=/usr/bin:/bin", "HOME=/var/empty", "LANG=C",
                              NULL};

#ifndef PAIR_FIXTURE
// Refuse ACLs rather than infer effective permissions from mode bits alone.
static bool plain(const char *path, uid_t uid, bool dir) {
  struct stat s;
  if (lstat(path, &s) || s.st_uid != uid || (s.st_mode & 06022))
    return false;
  if (dir ? !S_ISDIR(s.st_mode) : (!S_ISREG(s.st_mode) || s.st_nlink != 1))
    return false;
  errno = 0;
  acl_t acl = acl_get_file(path, ACL_TYPE_EXTENDED);
  if (!acl)
    return errno == ENOENT;
  acl_entry_t entry;
  int result = acl_get_entry(acl, ACL_FIRST_ENTRY, &entry);
  int reason = errno;
  acl_free(acl);
  return result == -1 && reason == EINVAL;
}

static void verify_release(void) {
  char root[] = RELEASE;
  char *paths[] = {root, NULL};
  FTS *tree = fts_open(paths, FTS_PHYSICAL | FTS_NOCHDIR | FTS_XDEV, NULL);
  require(tree != NULL);
  for (;;) {
    errno = 0;
    FTSENT *p = fts_read(tree);
    if (!p) {
      require(!errno);
      break;
    }
    if (p->fts_info == FTS_DP)
      continue;
    require((p->fts_info == FTS_D || p->fts_info == FTS_F) &&
            plain(p->fts_path, 0, p->fts_info == FTS_D));
  }
  require(fts_close(tree) == 0 && plain(NODE, 0, false) &&
          plain(RELEASE "/dist/andrea-read-pilot.js", 0, false) &&
          plain(RELEASE "/dist/andrea-owner-reader.js", 0, false));
}

static void identity(bool signer, const char *owner, char *config,
                     size_t size) {
  char *end = NULL;
  unsigned long n = strtoul(owner, &end, 10);
  require(*owner && !*end && n >= 501 && n < INT_MAX);
  struct passwd *pw = getpwuid((uid_t)n);
  require(pw && pw->pw_uid == n && !strncmp(pw->pw_dir, "/Users/", 7));
  int len = snprintf(config, size, "%s/Andrea_NanoBot", pw->pw_dir);
  require(len > 0 && (size_t)len < size);
  if (signer)
    pw = getpwnam("_andreapilot");
  require(pw != NULL);
  uid_t uid = pw->pw_uid;
  gid_t gid = pw->pw_gid;
  if (signer) {
    require(uid == 489 && gid == 489 &&
            !strcmp(pw->pw_shell, "/usr/bin/false") &&
            !strcmp(pw->pw_dir, "/var/empty"));
  } else {
    require(uid == n && gid != 0 && gid != 489);
  }
  require(setgroups(1, &gid) == 0 && setgid(gid) == 0 && setuid(uid) == 0);
  gid_t groups[NGROUPS_MAX];
  int count = getgroups(NGROUPS_MAX, groups);
  require(getuid() == uid && geteuid() == uid && getgid() == gid &&
          getegid() == gid && count >= 0);
  for (int i = 0; i < count; i++)
    require(groups[i] == gid);
  // Check access under the final identities without opening the provider file.
  char provider[PATH_MAX];
  len = snprintf(provider, sizeof provider, "%s/.env", config);
  require(len > 0 && (size_t)len < sizeof provider);
  if (signer) {
    require(access(provider, R_OK) == -1 && errno == EACCES);
    require(chdir(STATE) == 0 && access(CANARY, R_OK) == 0);
  } else {
    struct stat s;
    require(lstat(provider, &s) == 0 && S_ISREG(s.st_mode) &&
            s.st_uid == uid && s.st_nlink == 1 && (s.st_mode & 0777) == 0600 &&
            access(provider, R_OK) == 0);
    require(chdir("/var/empty") == 0 && access(CANARY, R_OK) == -1 &&
            errno == EACCES);
  }
}
#endif

static void final_exec(const char *path, char *const args[]) {
  require(getuid() != 0 && getuid() == geteuid());
  // Account lookup may itself have opened descriptors. Apply the same
  // descriptor allowlist again at the final (unprivileged) exec boundary.
  posix_spawnattr_t attr;
  posix_spawn_file_actions_t files;
  require(!posix_spawnattr_init(&attr) &&
          !posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETEXEC |
                                               POSIX_SPAWN_CLOEXEC_DEFAULT) &&
          !posix_spawn_file_actions_init(&files));
  for (int fd = 0; fd <= 3; fd++)
    require(!posix_spawn_file_actions_addinherit_np(&files, fd));
  posix_spawn(NULL, path, &files, &attr, args, clean);
  _exit(70);
}

static void worker(bool signer, const char *mode, char *owner) {
  struct sockaddr_un peer;
  socklen_t len = sizeof peer;
  require(getpeername(3, (struct sockaddr *)&peer, &len) == 0 &&
          peer.sun_family == AF_UNIX);
  struct rlimit core = {0, 0};
  require(setrlimit(RLIMIT_CORE, &core) == 0);
#ifdef PAIR_FIXTURE
  (void)owner;
  require(getuid() != 0 && getuid() == geteuid() && !getenv("PAIR_SENTINEL"));
  require(fcntl(99, F_GETFD) == -1 && errno == EBADF);
  if (!strcmp(mode, "stall")) {
    signal(SIGTERM, SIG_IGN);
    alarm(8);
    for (;;)
      pause();
  }
  if (!strcmp(mode, "crash")) {
    char byte = 0;
    alarm(5);
    if (signer) {
      require(read(3, &byte, 1) == 1 && byte == 'X');
      _exit(71);
    }
    signal(SIGTERM, SIG_IGN);
    require(write(3, "X", 1) == 1);
    for (;;)
      pause();
  }
#else
  char config[PATH_MAX] = {0};
  identity(signer, owner, config, sizeof config);
  if (!strcmp(mode, "run")) {
    char *const args[] = {NODE, "--no-global-search-paths",
                          signer ? RELEASE "/dist/andrea-read-pilot.js"
                                 : RELEASE "/dist/andrea-owner-reader.js",
                          signer ? NULL : config, NULL};
    final_exec(NODE, args);
  }
#endif
  // Test both directions without reading any configuration or opening a
  // listener.
  require(!strcmp(mode, "probe"));
  char uid[32], gid[32];
  snprintf(uid, sizeof uid, "%u", (unsigned)getuid());
  snprintf(gid, sizeof gid, "%u", (unsigned)getgid());
  char *const args[] = {SELF, "check", signer ? "signer" : "reader",
                        uid,  gid,     NULL};
  require(dup2(0, 99) == 99);
  final_exec(SELF, args);
}

static void check_child(bool signer, char *uid, char *gid) {
  require(getuid() != 0 && getuid() == geteuid() && getgid() == getegid());
  require(getuid() == strtoul(uid, NULL, 10) &&
          getgid() == strtoul(gid, NULL, 10));
  require(fcntl(99, F_GETFD) == -1 && errno == EBADF &&
          !getenv("PAIR_SENTINEL"));
#ifndef PAIR_FIXTURE
  gid_t groups[NGROUPS_MAX];
  int count = getgroups(NGROUPS_MAX, groups);
  require(count >= 0);
  for (int i = 0; i < count; i++)
    require(groups[i] == getgid());
  require((signer && getuid() == 489 && access(CANARY, R_OK) == 0) ||
          (!signer && getuid() >= 501 && access(CANARY, R_OK) == -1 &&
           errno == EACCES));
#endif
  struct sockaddr_un peer;
  socklen_t len = sizeof peer;
  require(getpeername(3, (struct sockaddr *)&peer, &len) == 0 &&
          peer.sun_family == AF_UNIX);
  alarm(5);
  char sent = signer ? 'S' : 'R', got = 0;
  require(write(3, &sent, 1) == 1 && read(3, &got, 1) == 1 &&
          got == (signer ? 'R' : 'S'));
  _exit(0);
}

static pid_t start(int endpoint, char *role, char *mode, char *owner) {
  posix_spawnattr_t attr;
  posix_spawn_file_actions_t files;
  int source = fcntl(endpoint, F_DUPFD_CLOEXEC, 10);
  if (source < 0 || posix_spawnattr_init(&attr) ||
      posix_spawnattr_setflags(&attr, POSIX_SPAWN_CLOEXEC_DEFAULT) ||
      posix_spawn_file_actions_init(&files))
    return -1;
  for (int i = 0; i < 3; i++)
    if (posix_spawn_file_actions_addopen(&files, i, "/dev/null", O_RDWR, 0))
      return -1;
  if (posix_spawn_file_actions_adddup2(&files, source, 3))
    return -1;
  char *const args[] = {SELF, role, mode, owner, NULL};
  pid_t pid;
  int rc = posix_spawn(&pid, SELF, &files, &attr, args, clean);
  close(source);
  posix_spawn_file_actions_destroy(&files);
  posix_spawnattr_destroy(&attr);
  return rc ? -1 : pid;
}

// Only signal an unreaped direct child. Never restart or replay a request.
static void retire(pid_t first, pid_t second) {
  pid_t child[] = {first, second};
  for (int i = 0; i < 2; i++)
    if (child[i] > 0)
      kill(child[i], SIGTERM);
  for (int tick = 0; tick < 40; tick++) {
    for (int i = 0; i < 2; i++) {
      if (child[i] <= 0)
        continue;
      pid_t result = waitpid(child[i], NULL, WNOHANG);
      if (result == child[i] || (result < 0 && errno == ECHILD))
        child[i] = -1;
    }
    if (child[0] <= 0 && child[1] <= 0)
      return;
    usleep(50000);
  }
  for (int i = 0; i < 2; i++)
    if (child[i] > 0)
      kill(child[i], SIGKILL);
  for (int i = 0; i < 2; i++)
    if (child[i] > 0)
      while (waitpid(child[i], NULL, 0) < 0 && errno == EINTR) {
      }
}

int main(int argc, char **argv) {
  umask(077);
  if (argc == 5 && !strcmp(argv[1], "check"))
    check_child(!strcmp(argv[2], "signer"), argv[3], argv[4]);
#ifdef PAIR_FIXTURE
  require(getuid() != 0 && geteuid() == getuid());
#else
  require(getuid() == 0 && geteuid() == 0 && plain("/Library", 0, true) &&
          plain(BASE, 0, true) && plain(SELF, 0, false));
#endif
  if (argc == 4 && (!strcmp(argv[1], "signer") || !strcmp(argv[1], "reader")))
    worker(!strcmp(argv[1], "signer"), argv[2], argv[3]);
  require(argc == 3);
  bool probe = !strcmp(argv[1], "probe");
#ifdef PAIR_FIXTURE
  require(probe || !strcmp(argv[1], "crash") || !strcmp(argv[1], "stall"));
#else
  require(probe || (!strcmp(argv[1], "run") && getppid() == 1));
  struct stat s;
  require(plain(STATE, 489, true) && !lstat(STATE, &s) &&
          (s.st_mode & 0777) == 0700 && plain(CANARY, 489, false) &&
          !lstat(CANARY, &s) && s.st_size == 0 && (s.st_mode & 0777) == 0600);
  if (!probe)
    verify_release();
#endif
  require(signal(SIGCHLD, SIG_DFL) != SIG_ERR &&
          signal(SIGINT, stop) != SIG_ERR && signal(SIGTERM, stop) != SIG_ERR);
  require(signal(SIGALRM, stop) != SIG_ERR);
  if (probe)
    alarm(12);
#ifdef PAIR_FIXTURE
  if (!strcmp(argv[1], "stall"))
    alarm(1);
#endif
  int pair[2];
  require(socketpair(AF_UNIX, SOCK_STREAM, 0, pair) == 0);
  pid_t reader = start(pair[0], "reader", argv[1], argv[2]);
  pid_t signer = reader > 0 ? start(pair[1], "signer", argv[1], argv[2]) : -1;
  close(pair[0]);
  close(pair[1]);
  bool success = reader > 0 && signer > 0;
  while (success && !stopping && (reader > 0 || signer > 0)) {
    int status;
    pid_t done = waitpid(-1, &status, WNOHANG);
    if (!done) {
      usleep(50000);
      continue;
    }
    if (done < 0 && errno == EINTR)
      continue;
    if (done < 0) {
      success = false;
      break;
    }
    if (done == reader)
      reader = -1;
    else if (done == signer)
      signer = -1;
    else
      continue;
    success = probe && WIFEXITED(status) && WEXITSTATUS(status) == 0;
  }
  alarm(0);
  retire(signer, reader);
  return success && !stopping ? 0 : 1;
}
