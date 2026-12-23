#!/usr/bin/python3
import base64
import contextlib
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import stat
import subprocess
import sys
sys.dont_write_bytecode=True
import time
import tarfile
import tempfile
import uuid
ID=re.compile(r'[a-f0-9]{32}\Z')
SHA=re.compile(r'[a-f0-9]{40}\Z')
IMAGE=re.compile(r'sha256:[a-f0-9]{64}\Z')
PIN=re.compile(r'[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}\Z')
OVERRIDE_HEADER='# xian-oa-release managed images only\n'
class Refused(Exception):
    pass
def failure_details(text):
    patterns=(
        r'Database isolation check failed: (?:invalid evidence|other sessions|scheduler has events)',
        r'预设超管初始化冲突：admin账号已绑定其他人员，请人工核对，不会自动换绑',
        r"Referencing column '[A-Za-z0-9_]+' and referenced column '[A-Za-z0-9_]+' in foreign key constraint '[A-Za-z0-9_]+' are incompatible\.",
        r'dependency failed to start: container [A-Za-z0-9_.-]+ is unhealthy',
        r'Bind for (?:[0-9.]+:)?[0-9]+ failed: port is already allocated',
    )
    text=re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', text)
    details=[match.group(0) for pattern in patterns for match in re.finditer(pattern, text)]
    path=r'(?:[A-Za-z0-9_-]{1,80}/){0,20}[A-Za-z0-9_.-]{1,100}'
    ts_descriptions={'2307': 'Cannot find module', '7006': 'Parameter implicitly has an any type'}
    for match in re.finditer(r'(?<![A-Za-z0-9_./-])(' + path + r'\.(?:tsx?|jsx?))\(([0-9]{1,6}),([0-9]{1,6})\): error TS([0-9]{4,5})\b', text):
        location, line, column, code=match.groups()
        detail=f'{location}({line},{column}): error TS{code}'
        if code in ts_descriptions:
            detail += ': ' + ts_descriptions[code]
        details.append(detail)
    for match in re.finditer(r'(?<![A-Za-z0-9_./-])(/?' + path + r'\.java):\[([0-9]{1,6}),([0-9]{1,6})\]\s+(cannot find symbol|package [A-Za-z0-9_.]{1,150} does not exist|incompatible types|illegal start of expression|reached end of file while parsing)\b', text):
        details.append(f'{match[1]}:[{match[2]},{match[3]}] {match[4]}')
    for match in re.finditer(r'\bnpm (?:ERR!|error) code (ERESOLVE|EUSAGE|ENOENT|EACCES|EPERM|ENOSPC|ENOMEM|EINTEGRITY|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|E401|E403|E404|ELIFECYCLE)\b', text):
        details.append('npm error code ' + match[1])
    for pattern in (r'\bCOMPILATION (?:ERROR|FAILURE)\b', r'\bno space left on device\b',
                    r'\bCannot connect to the Docker daemon\b', r'\bfailed to solve\b',
                    r'\bServer command timed out; inspect status\b'):
        details.extend(match.group(0) for match in re.finditer(pattern, text))
    return list(dict.fromkeys(details))[:4]
def require(ok, message):
    if not ok:
        raise Refused(message)
def obj(value, keys, required=()):
    require(type(value) is dict and set(value) <= set(keys) and set(required) <= set(value), 'Invalid object fields')
    return value
def unique(pairs):
    result={}
    for key, value in pairs:
        require(key not in result, 'Duplicate JSON field')
        result[key]=value
    return result
def loads(text):
    return json.loads(text, object_pairs_hook=unique, parse_constant=lambda _: (_ for _ in ()).throw(Refused('Invalid JSON number')))
def identifier(value):
    require(type(value) is str and ID.fullmatch(value), 'Invalid identifier')
    return value
def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
def secure(path, directory=False):
    path=Path(path)
    require(path.is_absolute(), 'Absolute configured path required')
    for item in reversed((path, *path.parents)):
        st=item.lstat()
        require(not stat.S_ISLNK(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022, 'Unsafe ownership or permissions')
    require(path.is_dir() if directory else path.is_file(), 'Unexpected file type')
    return path
def atomic(path, value, raw=False):
    path=Path(path)
    temporary=path.with_name('.' + path.name + '.' + secrets.token_hex(8))
    data=value if raw else json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n'
    fd=os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, 'w') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        dfd=os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)
    finally:
        if temporary.exists():
            temporary.unlink()
def process_identity(pid):
    require(type(pid) is int and pid > 0, 'Invalid worker PID')
    try:
        text=Path('/proc').joinpath(str(pid), 'stat').read_text()
    except FileNotFoundError:
        require(Path('/proc/self/stat').is_file(), 'Process evidence unavailable')
        return None
    fields=text.rsplit(')', 1)[1].split()
    require(text.split(' ', 1)[0] == str(pid) and len(fields) >= 20 and fields[19].isdecimal(), 'Invalid process evidence')
    boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    require(re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', boot), 'Invalid boot evidence')
    return {'bootId': boot, 'startTime': fields[19]}
def opt_root(value):
    require(type(value) is str and re.fullmatch(r'/opt/[A-Za-z0-9_/-]+', value), 'Controlled absolute /opt path required')
    p=Path(value)
    require(str(p) == value and '..' not in p.parts and len(p.parts) >= 3, 'Noncanonical /opt path')
    return p
def validate_profile(profile):
    keys=['repository', 'branch', 'target', 'roots', 'projects', 'baseImages', 'stateRoot', 'allowedNames']
    obj(profile, keys, keys)
    require(type(profile['repository']) is str and re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', profile['repository']) and not profile['repository'].endswith('.git'), 'GitHub owner/repository slug required')
    target=obj(profile['target'], ['alias', 'host', 'user', 'port'], ['alias', 'host', 'user', 'port'])
    require(type(target['alias']) is str and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*', target['alias']), 'Invalid SSH alias')
    require(type(target['host']) is str and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.:-]*', target['host']), 'Invalid SSH host')
    require(type(target['user']) is str and re.fullmatch(r'[a-z_][a-z0-9_-]*', target['user']), 'Invalid SSH user')
    require(type(target['port']) is int and 1 <= target['port'] <= 65535, 'Invalid SSH port')
    obj(profile['allowedNames'], ['dev', 'test'], ['dev', 'test'])
    for names in profile['allowedNames'].values():
        require(type(names) is list and 1 <= len(names) <= 32 and all(type(n) is str and n and n == n.strip() and len(n) <= 100 and not any(ord(c) < 32 or ord(c) == 127 for c in n) for n in names) and len(set(names)) == len(names), 'Invalid display-name authorization list')
    require(type(profile['branch']) is str and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_./-]{0,199}', profile['branch']) and '..' not in profile['branch'] and not profile['branch'].endswith('/'), 'Invalid branch')
    obj(profile['roots'], ['dev', 'test'], ['dev', 'test'])
    obj(profile['projects'], ['dev', 'test'], ['dev', 'test'])
    state=profile['stateRoot']
    require(type(state) is str and re.fullmatch(r'/(?:opt|var/lib)/[A-Za-z0-9_/-]+', state) and str(Path(state)) == state and all(p not in ('.', '..') for p in state.split('/')), 'Controlled private state path required')
    paths=[opt_root(v) for v in profile['roots'].values()] + [Path(state)]
    require(all(a != b and a not in b.parents and b not in a.parents for n, a in enumerate(paths) for b in paths[n+1:]), 'Separate state and deployment roots required')
    require(all(type(v) is str and re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,62}', v) for v in profile['projects'].values()) and len(set(profile['projects'].values())) == 2, 'Distinct controlled Compose projects required')
    obj(profile['baseImages'], ['node', 'mavenJava21', 'java', 'nginx'], ['node', 'mavenJava21', 'java', 'nginx'])
    require(all(type(v) is str and len(v) <= 512 and PIN.fullmatch(v) for v in profile['baseImages'].values()), 'Digest-pinned base images required')
    return profile
def validate_stage(entry):
    stage=entry.parent
    require(stage.parent == Path('/var/tmp') and re.fullmatch(r'dsh-release-[a-f0-9-]{36}', stage.name) and entry.name == 'script.py', 'Dedicated temporary stage required')
    uuid.UUID(stage.name[len('dsh-release-'):])
    for p, mode, directory in ((stage, 0o700, True), (entry, 0o600, False)):
        st=p.lstat()
        require(st.st_uid == 0 and stat.S_IMODE(st.st_mode) == mode and (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode)), 'Root-owned private temporary stage required')
    require(not stage.is_symlink() and not entry.is_symlink(), 'No temporary symlinks')
    return stage
def verify_bundle(bundle, stage):
    obj(bundle, ['path', 'sha256', 'size'], ['path', 'sha256', 'size'])
    require(bundle['path'] == str(stage / 'archive.tar.gz'), 'Bundle must be owned stage archive.tar.gz')
    require(type(bundle['sha256']) is str and re.fullmatch(r'[a-f0-9]{64}', bundle['sha256']), 'Invalid bundle SHA256')
    require(type(bundle['size']) is int and 0 < bundle['size'] <= 256 * 1024 * 1024, 'Bundle size out of bounds')
    path=Path(bundle['path'])
    st=path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o600 and st.st_size == bundle['size'], 'Unsafe bundle file or size mismatch')
    with path.open('rb') as stream:
        require(stream.read(2) == b'\x1f\x8b', 'Gzip archive required')
        stream.seek(0)
        sha=hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            sha.update(chunk)
    require(sha.hexdigest() == bundle['sha256'], 'Bundle SHA256 mismatch')
def extract_bundle(archive, destination):
    prefix=None
    seen=set()
    total=0
    with tarfile.open(archive, 'r:gz') as tar:
        for count, member in enumerate(tar, 1):
            require(count <= 100000, 'Too many archive entries')
            name=member.name.rstrip('/')
            parts=name.split('/')
            require(name and not name.startswith('/') and len(name) <= 1024 and all(p not in ('', '.', '..') for p in parts) and '\\' not in name and all(ord(c) >= 32 for c in name), 'Unsafe archive path')
            require(member.isdir() or member.isfile(), 'Archive links and devices forbidden')
            if prefix is None:
                prefix=parts[0]
            require(parts[0] == prefix, 'Single GitHub archive prefix required')
            if len(parts) == 1:
                require(member.isdir(), 'Archive prefix must be directory')
                continue
            relative='/'.join(parts[1:])
            require(relative not in seen, 'Duplicate archive entry')
            seen.add(relative)
            require(not any(p in ('.git', '.ssh', 'node_modules', 'target') or p == '.env' or p.startswith('.env.') or p in ('.npmrc', 'settings.xml') or p.endswith(('.pem', '.key', '.env')) for p in parts[1:]), 'Secret or generated paths forbidden in archive')
            target=destination.joinpath(*parts[1:])
            require(destination.resolve() in target.resolve().parents, 'Extraction escaped destination')
            if member.isdir():
                target.mkdir(mode=0o700, parents=True, exist_ok=True)
                continue
            require(0 <= member.size <= 64 * 1024 * 1024, 'Archive member too large')
            total += member.size
            require(total <= 1024 * 1024 * 1024, 'Expanded archive too large')
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            source=tar.extractfile(member)
            require(source is not None, 'Archive member missing')
            with source, target.open('xb') as output:
                remaining=member.size
                while remaining:
                    chunk=source.read(min(1024 * 1024, remaining))
                    require(chunk, 'Truncated archive member')
                    output.write(chunk)
                    remaining -= len(chunk)
            target.chmod(0o700 if member.mode & 0o111 else 0o600)
    require(prefix is not None, 'Empty archive')
class Release:
    def __init__(self, profile):
        require(os.geteuid() == 0, 'Root temporary entry required')
        self.entry=Path(__file__).absolute()
        self.stage=validate_stage(self.entry)
        self.stage_identity=self.stage.stat()
        self.keep_stage=False
        broker=os.environ.get('DSH_RELEASE_BROKER') == '1'
        self.project_id=os.environ.get('DSH_RELEASE_PROJECT_ID')
        require(self.project_id is None or (broker and re.fullmatch(r'[a-z][a-z0-9-]{0,39}', self.project_id)), 'Invalid broker project identity')
        allowed={'script.py', 'archive.tar.gz', 'build.py', 'database.py', 'schema-plan.py', 'mcp-compose.py'} if broker else {'script.py', 'archive.tar.gz'}
        require(set(p.name for p in self.stage.iterdir()) <= allowed, 'Unexpected temporary stage contents')
        self.profile=validate_profile(profile)
        self.profile_id=digest(profile)
        self.roots={k: Path(v) for k, v in profile['roots'].items()}
        self.projects=profile['projects']
        for root in self.roots.values():
            secure(root, True)
        self.state=Path(profile['stateRoot'])
        if not self.state.exists():
            secure(self.state.parent, True)
            self.state.mkdir(mode=0o700)
        secure(self.state, True)
        require(stat.S_IMODE(self.state.stat().st_mode) == 0o700, 'Private state directory required')
        marker=self.state / 'profile.json'
        if marker.exists():
            require(loads(secure(marker).read_text()) == profile, 'State profile mismatch')
        else:
            with self.lock('profile'):
                if marker.exists():
                    require(loads(secure(marker).read_text()) == profile, 'State profile mismatch')
                else:
                    atomic(marker, profile)
        docker_config=self.state / 'docker-config'
        if not docker_config.exists():
            docker_config.mkdir(mode=0o700)
        secure(docker_config, True)
        require(not any(docker_config.iterdir()), 'Empty credential-free Docker config required')
        self.config={'docker': '/usr/bin/docker', 'baseImages': profile['baseImages']}
        secure(self.config['docker'])
        self.user=os.environ.get('SUDO_USER', '')
        uid=os.environ.get('SUDO_UID', '')
        require(self.user and uid.isdecimal() and pwd.getpwnam(self.user).pw_uid == int(uid), 'Verified sudo identity required')
        self.env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8', 'HOME': str(self.state), 'DOCKER_CONFIG': str(docker_config)}
        self.broker=broker
        # Server policy, never a member-supplied switch or a fallback on MCP failure.
        self.oa_only=broker and self.project_id is None
        require(self.broker or self.user == profile['target']['user'], 'Configured SSH user mismatch')
        if self.broker:
            self.env['DSH_RELEASE_BROKER']='1'
            mysql_image=os.environ.get('DSH_RELEASE_MYSQL_IMAGE', '')
            require(PIN.fullmatch(mysql_image), 'Reviewed isolated MySQL image required')
            self.env['DSH_RELEASE_MYSQL_IMAGE']=mysql_image
            mcp_image=os.environ.get('DSH_RELEASE_MCP_IMAGE')
            if mcp_image is not None:
                require(PIN.fullmatch(mcp_image), 'Digest-pinned MCP Python image required')
                self.env['DSH_RELEASE_MCP_IMAGE']=mcp_image
            if self.project_id is not None:
                self.env['DSH_RELEASE_PROJECT_ID']=self.project_id
    def authorize(self, environment):
        require(environment in self.roots, 'Unknown environment')
    def database_enabled(self):
        return getattr(self, 'broker', False) and getattr(self, 'project_id', None) is None
    def oa_dev(self, environment):
        return environment == 'dev' and getattr(self, 'oa_only', False)
    def mcp_enabled(self, environment):
        return environment == 'dev' and getattr(self, 'broker', False) and getattr(self, 'project_id', None) is None and not self.oa_dev(environment)
    def require_mcp_absent(self, environment):
        if self.oa_dev(environment):
            # Compose ps may hide orphans after the administrator removes the service.
            ids=self.run([self.config['docker'], 'ps', '-a', '-q', '--filter',
                          'label=com.docker.compose.project=' + self.projects[environment],
                          '--filter', 'label=com.docker.compose.service=mcp'])
            require(not ids.strip(), 'OA-only migration required')
    def app_services(self, environment):
        return ('api', 'web', 'mcp') if self.mcp_enabled(environment) else ('api', 'web')
    def mcp_compose(self):
        import importlib.util
        require(self.mcp_enabled('dev'), 'Dev MCP requires reviewed OA broker')
        if not hasattr(self, '_mcp_compose'):
            validate_stage(self.entry)
            helper=self.stage / 'mcp-compose.py'
            metadata=helper.lstat()
            require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == 0 and metadata.st_nlink == 1 and stat.S_IMODE(metadata.st_mode) == 0o600, 'Root-owned private MCP Compose helper required')
            spec=importlib.util.spec_from_file_location('mcp_compose', helper)
            module=importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            self._mcp_compose=module
        return self._mcp_compose
    @staticmethod
    def mcp_snapshot(value, bound=True):
        require(type(value) is dict, 'Dev MCP snapshot required')
        require(type(value.get('head')) is str and SHA.fullmatch(value['head']), 'Dev MCP source binding required')
        require(value.get('deploymentMode') == 'compose', 'Compose MCP snapshot required')
        require(value.get('status') in ('prepared', 'applying', 'verified', 'uncertain', 'failed'), 'Invalid Dev MCP status')
        require(value.get('authAcceptance') == 'pending-reconnect', 'Dev MCP authentication must be reaccepted after reconnect')
        require(type(value.get('reconnectRequired')) is bool, 'Invalid Dev MCP reconnect state')
        result={key: value[key] for key in ('head', 'deploymentMode', 'status', 'reconnectRequired', 'authAcceptance')}
        if 'restartUncertain' in value:
            require(type(value['restartUncertain']) is bool, 'Invalid MCP restart uncertainty')
            result['restartUncertain']=value['restartUncertain']
        for name, pattern in (('bundleSha256', re.compile(r'[a-f0-9]{64}\Z')), ('imageId', IMAGE)):
            if bound or name in value:
                require(type(value.get(name)) is str and pattern.fullmatch(value[name]), 'Invalid Dev MCP artifact binding')
                result[name]=value[name]
        return result
    def mcp_metadata(self, image, head):
        value=self.mcp_compose().artifact_metadata(self, image, head)
        require(value.get('head') == head and value.get('imageId') == image, 'MCP artifact identity mismatch')
        return self.mcp_snapshot({**value, 'deploymentMode': 'compose', 'status': 'prepared',
                                  'reconnectRequired': False, 'authAcceptance': 'pending-reconnect'})
    def mcp_candidate(self, source):
        try:
            snapshot=self.mcp_snapshot(source.get('mcp'))
            require(snapshot['status'] == 'verified' and snapshot['head'] == source['head']
                    and set(source['images']) == {'api', 'web', 'mcp'} and source['images']['mcp'] == snapshot['imageId'],
                    'Verified same-source Compose MCP release required for restore')
            current=self.mcp_metadata(snapshot['imageId'], source['head'])
            require(all(current[k] == snapshot[k] for k in ('head', 'imageId', 'bundleSha256')), 'MCP historical artifact changed')
            return current
        except Exception:
            raise Refused('MCP restore snapshot required') from None
    def mcp_preflight(self, build=False):
        try:
            if build:
                require(PIN.fullmatch(self.env.get('DSH_RELEASE_MCP_IMAGE', '')), 'MCP Python image not configured')
            config=self.config_snapshot('dev', override=self.active_override('dev'))
            image=config['services']['mcp']['image']
            if build and PIN.fullmatch(image):
                require(image == self.env.get('DSH_RELEASE_MCP_IMAGE'), 'MCP bootstrap base differs from reviewed Python image')
        except Exception:
            raise Refused('MCP deployment setup required') from None
    def verify_mcp(self, snapshot, head, observed=None, previous=None):
        expected=self.mcp_snapshot(snapshot)
        require(expected['head'] == head, 'Dev MCP source differs from application source')
        actual=self.mcp_metadata(expected['imageId'], head)
        require(all(actual[k] == expected[k] for k in ('head', 'imageId', 'bundleSha256')), 'Dev MCP artifact drift')
        config=self.config_snapshot('dev', override=self.active_override('dev'))
        require(config['services']['mcp']['image'] == expected['imageId'], 'MCP Compose image drift')
        observed=observed if observed is not None else self.observe('dev')
        require(observed.get('mcp', {}).get('healthy') is True and observed['mcp'].get('imageId') == expected['imageId'], 'Dev MCP runtime drift')
        self.mcp_runtime_identity(observed['mcp'])
        changed=self.mcp_restart_changed(previous, observed) if previous is not None else expected['reconnectRequired']
        return {**expected, 'status': 'verified', 'reconnectRequired': changed if previous is not None else expected['reconnectRequired'], 'restartUncertain': False}
    @staticmethod
    def mcp_runtime_identity(row):
        require(type(row) is dict and type(row.get('containerId')) is str
                and re.fullmatch(r'[a-f0-9]{64}', row['containerId'])
                and type(row.get('startedAt')) is str
                and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z', row['startedAt']),
                'MCP runtime identity evidence required')
        try:
            datetime.datetime.fromisoformat(row['startedAt'].replace('Z', '+00:00'))
        except ValueError:
            raise Refused('MCP runtime identity evidence required') from None
        return row['containerId'], row['startedAt']
    def mcp_restart_changed(self, previous, observed):
        current=self.mcp_runtime_identity(observed.get('mcp'))
        before=previous.get('mcp')
        if type(before) is dict and before.get('present') is False:
            return True
        return self.mcp_runtime_identity(before) != current
    def validate_mcp_runtime(self, row, image):
        policy=self.mcp_compose().canonical_mcp_service(image)
        config=row.get('Config', {})
        host=row.get('HostConfig', {})
        images=loads(self.run([self.config['docker'], 'image', 'inspect', image]))
        require(type(images) is list and len(images) == 1 and images[0].get('Id') == image, 'MCP runtime image unavailable')
        base=images[0].get('Config', {})
        labels=base.get('Labels', {})
        require(type(labels.get('org.opencontainers.image.revision')) is str
                and SHA.fullmatch(labels['org.opencontainers.image.revision'])
                and type(labels.get('io.xian.mcp.bundle-sha256')) is str
                and re.fullmatch(r'[a-f0-9]{64}', labels['io.xian.mcp.bundle-sha256'])
                and all(config.get('Labels', {}).get(k) == labels[k] for k in ('org.opencontainers.image.revision', 'io.xian.mcp.bundle-sha256')),
                'MCP runtime provenance mismatch')
        def envmap(values):
            require(type(values) is list and all(type(v) is str and '=' in v for v in values), 'Invalid MCP runtime environment')
            pairs=[v.split('=', 1) for v in values]
            require(len({k for k, _ in pairs}) == len(pairs), 'Duplicate MCP runtime environment')
            return dict(pairs)
        expected_env={**envmap(base.get('Env') or []), **policy['environment']}
        require(envmap(config.get('Env') or []) == expected_env and config.get('User') == policy['user']
                and config.get('Cmd') == policy['command'] and not config.get('Entrypoint')
                and config.get('WorkingDir', '') == base.get('WorkingDir', ''), 'MCP runtime command or environment drift')
        require(config.get('Healthcheck') == {'Test': policy['healthcheck']['test'], 'Interval': 10000000000,
                'Timeout': 5000000000, 'StartPeriod': 10000000000, 'Retries': 3}, 'MCP runtime health policy drift')
        require(host.get('ReadonlyRootfs') is True and host.get('Privileged') is False
                and host.get('CapDrop') == ['ALL'] and not host.get('CapAdd')
                and host.get('SecurityOpt') in (['no-new-privileges'], ['no-new-privileges:true'], ['no-new-privileges=true'])
                and host.get('Tmpfs') == {'/tmp': 'nosuid,nodev,noexec,size=16m'}
                and host.get('PidsLimit') == 128 and host.get('NanoCpus') == 500000000
                and host.get('Memory') == 268435456 and host.get('RestartPolicy') == {'Name': 'unless-stopped', 'MaximumRetryCount': 0},
                'MCP runtime security policy drift')
        require(not row.get('Mounts') and not host.get('Binds') and not host.get('Mounts')
                and not host.get('Devices') and not host.get('DeviceRequests') and not host.get('VolumesFrom')
                and not host.get('PidMode') and not host.get('IpcMode') in ('host',) and not host.get('ExtraHosts')
                and not host.get('Links') and not host.get('PublishAllPorts'), 'MCP runtime mount or privilege drift')
        network=self.projects['dev'] + '_internal'
        require(host.get('NetworkMode') == network and set(row.get('NetworkSettings', {}).get('Networks', {})) == {network}
                and host.get('PortBindings') == {'18767/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '18767'}]},
                'MCP runtime network drift')
    def database_helper(self, name):
        import importlib.util
        require(self.database_enabled(), 'Database automation requires reviewed OA broker')
        validate_stage(self.entry)
        require(name in ('database.py', 'schema-plan.py'), 'Unknown database helper')
        helper=self.stage / name
        helper_stat=helper.lstat()
        require(stat.S_ISREG(helper_stat.st_mode) and helper_stat.st_uid == 0 and
                stat.S_IMODE(helper_stat.st_mode) == 0o600 and helper_stat.st_nlink == 1,
                'Private database helper required')
        spec=importlib.util.spec_from_file_location(name.replace('-', '_'), helper)
        module=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    def database(self, environment):
        return self.database_helper('database.py').Database(self, environment)
    def cleanup(self):
        if self.keep_stage:
            return
        validate_stage(self.entry)
        observed=self.stage.stat()
        require((observed.st_dev, observed.st_ino) == (self.stage_identity.st_dev, self.stage_identity.st_ino), 'Stage replaced')
        require(self.stage.resolve() == self.stage and self.stage.parent == Path('/var/tmp'), 'Cleanup target mismatch')
        shutil.rmtree(self.stage)
    @contextlib.contextmanager
    def lock(self, name, blocking=True):
        legacy_fd=None
        if getattr(self, 'broker', False) and getattr(self, 'project_id', None) is None and name.startswith('operation-'):
            legacy=Path('/var/lib/xian-oa-release/.release.lock')
            secure(legacy.parent, True)
            legacy_fd=os.open(legacy, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            try:
                secure(legacy)
                fcntl.flock(legacy_fd, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
            except Exception:
                os.close(legacy_fd)
                raise Refused('Another release entry owns the shared server lock')
        fd=None
        try:
            fd=os.open(self.state / (name + '.lock'), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            fcntl.flock(fd, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
            yield
        except BlockingIOError:
            raise Refused('Another job owns this environment')
        finally:
            if fd is not None:
                os.close(fd)
            if legacy_fd is not None:
                os.close(legacy_fd)
    @contextlib.contextmanager
    def operation_lock_observation(self, environment):
        fd=None
        observation='unknown'
        try:
            require(environment in ('dev', 'test'), 'Invalid lock environment')
            path=self.state / ('operation-' + environment + '.lock')
            secure(path)
            fd=os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            before=os.fstat(fd)
            require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1, 'Unsafe operation lock')
            try:
                fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                observation='free'
            except BlockingIOError:
                observation='held'
            after=path.lstat()
            require(not stat.S_ISLNK(after.st_mode) and (before.st_dev, before.st_ino) == (after.st_dev, after.st_ino), 'Operation lock replaced')
        except (OSError, Refused, ValueError):
            observation='unknown'
        try:
            yield observation
        finally:
            if fd is not None:
                os.close(fd)
    @staticmethod
    def queued_expired(job):
        created=job.get('createdAt')
        return job.get('status') == 'pending' and job.get('stage') == 'queued' and job.get('workerPid') is None and type(created) is int and 0 <= created <= time.time() - 60
    def activity(self, job):
        if job.get('status') in ('ready', 'accepted', 'failed'):
            return {'state': 'finished'}
        state='unknown'
        pid=job.get('workerPid')
        if type(pid) is not int or pid <= 0:
            if self.queued_expired(job):
                with self.operation_lock_observation(job.get('environment')) as lock:
                    state='interrupted' if lock == 'free' else 'unknown'
            return {'state': state}
        try:
            with self.operation_lock_observation(job.get('environment')) as lock:
                current=process_identity(pid)
                recorded=job.get('workerIdentity')
                valid=(type(recorded) is dict and set(recorded) == {'bootId', 'startTime'}
                         and type(recorded['bootId']) is str and type(recorded['startTime']) is str
                         and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', recorded['bootId'])
                         and recorded['startTime'].isdecimal())
                if current is None or (valid and current != recorded):
                    if lock == 'free':
                        state='interrupted'
                elif valid and current == recorded and lock == 'held':
                    if process_identity(pid) == recorded:
                        state='active'
        except (OSError, Refused, ValueError, IndexError):
            pass
        return {'state': state}
    def observed_public_job(self, job):
        if job.get('status') in ('failed', 'uncertain') and job.get('stage') in ('applying', 'health') and job.get('images'):
            job={**job, 'errorDetails': self.deployment_failure_details(job)}
        result={**self.public_job(job), 'activity': self.activity(job)}
        if self.queued_expired(job) and result['activity']['state'] == 'interrupted':
            result.update(status='failed', errorCode='WORKER_NOT_STARTED', errorSummary='工作进程未启动；未改库，可发起新任务。')
        return result
    def get(self, kind, key):
        return loads(secure(self.state / (kind + '-' + identifier(key) + '.json')).read_text())
    def put(self, kind, key, data):
        if kind == 'job':
            data['updatedAt']=int(time.time())
            if data.get('status') in ('ready', 'accepted', 'failed', 'uncertain'):
                data.setdefault('finishedAt', data['updatedAt'])
        atomic(self.state / (kind + '-' + identifier(key) + '.json'), data)
    def run(self, argv, cwd=None, extra=None, timeout=120):
        env=dict(self.env)
        env.update(extra or {})
        with __import__('tempfile').TemporaryFile() as output:
            timed_out=False
            try:
                result=subprocess.run(argv, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT, timeout=timeout, check=False)
            except subprocess.TimeoutExpired:
                timed_out=True
            size=output.seek(0, os.SEEK_END)
            if timed_out or result.returncode != 0:
                output.seek(0)
                diagnostic_bytes=output.read(512 * 1024)
                if size > len(diagnostic_bytes):
                    output.seek(max(len(diagnostic_bytes), size - 512 * 1024))
                    diagnostic_bytes += output.read(512 * 1024)
                diagnostic=self.state / 'last-command-failure.log'
                fd=os.open(diagnostic, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
                try:
                    os.fchmod(fd, 0o600)
                    with os.fdopen(fd, 'wb', closefd=False) as log:
                        log.write(diagnostic_bytes)
                finally:
                    os.close(fd)
                self.last_failure_details=failure_details(diagnostic_bytes.decode('utf-8', errors='replace'))
                if timed_out:
                    raise Refused('Server command timed out; inspect status')
                raise Refused('Server command failed (output withheld; no business secrets exposed)')
            require(size <= 8 * 1024 * 1024, 'Server command output too large')
            output.seek(0)
            return output.read().decode('utf-8')
    @contextlib.contextmanager
    def checkout(self, key, head=None):
        job=self.get('job', identifier(key))
        bundle=job['bundle']
        verify_bundle(bundle, self.stage)
        path=self.stage / ('source-' + key)
        path.mkdir(mode=0o700)
        extract_bundle(Path(bundle['path']), path)
        yield path, head
    def compose(self, environment, args, images=None, override=False):
        root=self.roots[environment]
        secure(root, True)
        secure(root / 'compose.yaml')
        command=[self.config['docker'], 'compose', '--project-directory', str(root), '-p', self.projects[environment], '-f', str(root / 'compose.yaml')]
        if override:
            secure(root / 'compose.override.yaml')
            command += ['-f', str(root / 'compose.override.yaml')]
        extra={'API_IMAGE': images['api'], 'WEB_IMAGE': images['web'], **({'MCP_IMAGE': images['mcp']} if 'mcp' in images else {})} if images else {}
        return self.run([*command, *args], cwd=root, extra=extra, timeout=180)
    def config_snapshot(self, environment, images=None, override=False):
        value=loads(self.compose(environment, ['config', '--format', 'json'], images, override))
        if self.oa_dev(environment):
            require('mcp' not in value.get('services', {}), 'OA-only migration required')
            self.require_mcp_absent(environment)
        if self.mcp_enabled(environment):
            try:
                require(set(value.get('services', {})) == {'api', 'web', 'mcp', 'db'}, 'MCP service required')
                self.mcp_compose().validate_mcp_service(value, value['services']['mcp']['image'])
                networks=value.get('networks')
                expected_network={'name': self.projects[environment] + '_internal'}
                require(networks in ({'internal': expected_network}, {'internal': {**expected_network, 'ipam': {}}}), 'MCP dedicated Compose network required')
            except Exception:
                raise Refused('MCP deployment setup required') from None
        else:
            require(set(value.get('services', {})) == {'api', 'web', 'db'}, 'Unexpected compose service set')
        require(not value['services']['api'].get('volumes'), 'API artifact mounts need separate manual review')
        root=self.roots[environment]
        mounts=value['services']['web'].get('volumes', [])
        require(len(mounts) == 1 and mounts[0].get('type') == 'bind' and mounts[0].get('source') == str(root / 'nginx.conf') and mounts[0].get('target') == '/etc/nginx/conf.d/default.conf' and mounts[0].get('read_only') is True, 'Unexpected web mounts')
        return value
    def active_override(self, environment):
        root=self.roots[environment]
        for name in ('compose.override.yml', 'docker-compose.override.yml', 'docker-compose.override.yaml'):
            require(not (root / name).exists(), 'Unreviewed alternate override')
        path=root / 'compose.override.yaml'
        if not path.exists():
            require(not path.is_symlink(), 'Unsafe override symlink')
            return False
        content=secure(path).read_text()
        if self.oa_dev(environment):
            require('\n  mcp:' not in content, 'OA-only migration required')
        mcp=r'(?:  mcp:\n    image: sha256:[a-f0-9]{64}\n)?' if self.mcp_enabled(environment) else ''
        require(re.fullmatch(re.escape(OVERRIDE_HEADER) + r'services:\n  api:\n    image: sha256:[a-f0-9]{64}\n  web:\n    image: sha256:[a-f0-9]{64}\n' + mcp, content), 'Existing override is not release-managed images only')
        return True
    def inspect_images(self, images):
        require(type(images) is dict and set(images) in ({'api', 'web'}, {'api', 'web', 'mcp'}) and all(type(x) is str and IMAGE.fullmatch(x) for x in images.values()), 'Local image IDs required')
        for image in images.values():
            require(self.run([self.config['docker'], 'image', 'inspect', '--format', '{{.Id}}', image]).strip() == image, 'Local image ID not available')
    def observe(self, environment):
        self.require_mcp_absent(environment)
        result={}
        for service in (*self.app_services(environment), 'db'):
            ids=self.compose(environment, ['ps', '-a', '-q', service], override=self.active_override(environment)).split()
            if service == 'mcp' and not ids:
                result[service]={'present': False, 'healthy': False}
                continue
            require(len(ids) == 1, 'Expected one existing container per service')
            rows=loads(self.run([self.config['docker'], 'inspect', ids[0]]))
            require(type(rows) is list and len(rows) == 1, 'Invalid container inspect')
            row=rows[0]
            labels=row.get('Config', {}).get('Labels', {})
            require(labels.get('com.docker.compose.project') == self.projects[environment] and labels.get('com.docker.compose.service') == service, 'Container project identity mismatch')
            if service == 'mcp':
                self.validate_mcp_runtime(row, row['Image'])
            result[service]={'containerId': row['Id'], 'imageId': row['Image'], 'healthy': row.get('State', {}).get('Running') is True and row.get('State', {}).get('Health', {}).get('Status') == 'healthy'}
            if service == 'mcp':
                result[service].update(present=True, startedAt=row.get('State', {}).get('StartedAt'), restartCount=row.get('RestartCount'))
                self.mcp_runtime_identity(result[service])
        return result
    def deployment_failure_details(self, job):
        details=list(job.get('errorDetails', [])) + list(getattr(self, 'last_failure_details', []))
        for service in ('api', 'web'):
            try:
                ids=self.compose(job['environment'], ['ps', '-a', '-q', service], override=True).split()
                require(len(ids) == 1 and re.fullmatch(r'[a-f0-9]{64}', ids[0]), 'Invalid diagnostic container')
                rows=loads(self.run([self.config['docker'], 'inspect', ids[0]], timeout=10))
                row=rows[0]
                labels=row.get('Config', {}).get('Labels', {})
                require(row['Image'] == job['images'][service] and labels.get('com.docker.compose.project') == self.projects[job['environment']] and labels.get('com.docker.compose.service') == service, 'Diagnostic container identity mismatch')
                logs=self.run([self.config['docker'], 'logs', '--tail', '200', '--since', str(job['createdAt']), ids[0]], timeout=10)
                details.extend(failure_details(logs))
            except Exception:
                continue
        return list(dict.fromkeys(details))[:4]
    def check(self, body):
        obj(body, ['head'], ['head'])
        require(type(body['head']) is str and SHA.fullmatch(body['head']), 'Full GitHub commit SHA required')
        self.authorize('dev')
        with self.lock('operation-dev', blocking=False):
            return self.plan(secrets.token_hex(16), 'dev', body['head'])
    def plan(self, key, environment, head, images=None, release=None):
        mcp_required=self.mcp_enabled(environment)
        if mcp_required:
            self.mcp_preflight(build=images is None)
        if environment == 'test' and self.database_enabled():
            for path in self.state.glob('job-*.json'):
                prior=loads(secure(path).read_text())
                require(not (prior.get('environment') == 'test' and prior.get('stage') == 'db-restore-failed'),
                        'Test database recovery failed; manual recovery required before retry')
        override=self.active_override(environment)
        config=self.config_snapshot(environment, override=override)
        try:
            observed=self.observe(environment)
            schema_repair=environment == 'test' and self.database_enabled() and images is not None and release is not None
            joint_restore=(mcp_required or self.oa_dev(environment)) and images is not None
            require(observed['db']['healthy'] and (schema_repair or joint_restore or all(x['healthy'] or (s == 'mcp' and x.get('present') is False) for s, x in observed.items())), 'Existing services must be healthy')
        except Refused as error:
            if str(error) not in ('Expected one existing container per service', 'Existing services must be healthy'):
                raise
            details=[]
            for service in ('api', 'web'):
                try:
                    ids=self.compose(environment, ['ps', '-a', '-q', service], override=override).split()
                    require(len(ids) == 1 and re.fullmatch(r'[a-f0-9]{64}', ids[0]), 'Invalid diagnostic container')
                    rows=loads(self.run([self.config['docker'], 'inspect', ids[0]], timeout=10))
                    row=rows[0]
                    labels=row.get('Config', {}).get('Labels', {})
                    require(labels.get('com.docker.compose.project') == self.projects[environment] and labels.get('com.docker.compose.service') == service and row['Config']['Image'] == config['services'][service]['image'], 'Diagnostic container identity mismatch')
                    logs=self.run([self.config['docker'], 'logs', '--tail', '200', ids[0]], timeout=10)
                    details.extend(failure_details(logs))
                except Exception:
                    continue
            if details:
                raise Refused('Preflight service failure: ' + '；'.join(dict.fromkeys(details)))
            raise
        value={'planId': key, 'environment': environment, 'remote': {'repository': self.profile['repository'], 'branch': self.profile['branch'], 'head': head}, 'expiresAt': int(time.time()) + 300, 'actor': self.user, 'fingerprint': digest(config), 'previous': observed, 'images': images, 'sourceReleaseId': release}
        if mcp_required:
            value['mcpRequired']=True
        if self.oa_dev(environment):
            value['deploymentMode']='oa-only'
        self.put('plan', key, value)
        result={k: value[k] for k in ('planId', 'environment', 'remote', 'expiresAt')}
        if self.oa_dev(environment):
            result.update(capabilities={'oaOnlyRelease': 1}, deploymentMode='oa-only')
        if mcp_required:
            result['capabilities']={'devMcpRelease': 2}
            result['deploymentMode']='compose'
        return result
    @staticmethod
    def promotion_source(job):
        images=job.get('images')
        head=job.get('head')
        return (job.get('environment') == 'dev' and job.get('status') in ('ready', 'accepted')
                and type(head) is str and SHA.fullmatch(head) is not None
                and type(images) is dict and set(images) in ({'api', 'web'}, {'api', 'web', 'mcp'})
                and all(type(image) is str and IMAGE.fullmatch(image) for image in images.values()))
    def promote(self, body):
        obj(body, ['releaseId'], ['releaseId'])
        self.authorize('test')
        source=self.get('job', body['releaseId'])
        require(self.promotion_source(source), 'Successful dev job with images and head required')
        images={s: source['images'][s] for s in ('api', 'web')}
        self.inspect_images(images)
        with self.lock('operation-test', blocking=False):
            result=self.plan(secrets.token_hex(16), 'test', source['head'], images, body['releaseId'])
            if self.database_enabled():
                snapshot=source.get('databaseSchema')
                require(snapshot is None or type(snapshot) is dict, 'Invalid dev schema snapshot')
                observed_dev=self.observe('dev')
                require(all(observed_dev[s]['healthy'] and observed_dev[s]['imageId'] == source['images'][s]
                            for s in ('api', 'web')), 'Dev images changed since schema snapshot')
                current_schema=self.database('dev').snapshot()
                snapshot_origin='verified-dev-release'
                if snapshot is None:
                    snapshot=current_schema
                    snapshot_origin='live-healthy-legacy-dev'
                snapshot=self.database_helper('database.py').canonical_schema(snapshot)
                require(current_schema == snapshot, 'Dev schema changed since verified release; publish dev first')
                target=self.database('test')
                target_schema=target.snapshot()
                plan=self.get('plan', result['planId'])
                plan.update(databaseSchema=snapshot, databaseTargetSchema=target_schema,
                            databaseMigrationVersion=2, databaseSchemaOrigin=snapshot_origin)
                self.put('plan', result['planId'], plan)
                result['databaseMigration']='full-dev-schema-retain-test-data'
                result['databaseChangeCount']=sum(snapshot.get('tables', {}).get(name) != target_schema.get('tables', {}).get(name)
                                                    for name in set(snapshot.get('tables', {})) | set(target_schema.get('tables', {})))
            return result
    def restore(self, body):
        obj(body, ['environment', 'jobId'], ['environment', 'jobId'])
        environment=body['environment']
        require(environment in ('dev', 'test'), 'Invalid restore environment')
        self.authorize(environment)
        source=self.get('job', body['jobId'])
        require(not (environment == 'test' and self.database_enabled()), 'Test image-only restore requires database compatibility review')
        require(self.restore_source(source, environment), 'Successful same-environment job required')
        images={s: source['images'][s] for s in self.app_services(environment)}
        self.inspect_images(images)
        if self.mcp_enabled(environment):
            self.mcp_candidate(source)
            self.mcp_preflight()
        with self.lock('operation-' + environment, blocking=False):
            result=self.plan(secrets.token_hex(16), environment, source['head'], images, body['jobId'])
            plan=self.get('plan', result['planId'])
            plan['operation']='restore'
            self.put('plan', result['planId'], plan)
            return {**result, 'operation': 'restore'}
    def restore_source(self, job, environment):
        return (job.get('environment') == environment and environment in ('dev', 'test')
                and job.get('status') in ('ready', 'accepted')
                and type(job.get('head')) is str and SHA.fullmatch(job['head']) is not None
                and type(job.get('images')) is dict and (set(job['images']) == set(self.app_services(environment))
                    or (self.oa_dev(environment) and job.get('deploymentMode') is None and set(job['images']) == {'api','web','mcp'}))
                and all(type(v) is str and IMAGE.fullmatch(v) for v in job['images'].values()))
    def new_operation_allowed(self, environment, plan=None):
        jobs=[loads(secure(p).read_text()) for p in self.state.glob('job-*.json')]
        cleared={key for done in jobs if done.get('environment') == environment and
                   (done.get('status') in ('ready', 'accepted') or done.get('recoverySucceeded'))
                   for key in done.get('recoveredMaintenance', [])}
        recovered=[]
        for old in jobs:
            if old['environment'] != environment or old.get('jobId') in cleared:
                continue
            if environment == 'test' and plan and old.get('maintenance') and self.database_enabled() and self.database('test').backup_failure_recoverable(old, plan, process_identity):
                recovered.append(old['jobId'])
                continue
            db=old.get('database') or {}
            require(not (old.get('maintenance') or (old.get('stage', '').startswith('db-') and old['stage'] != 'db-preflight' and not old.get('recoverySucceeded')) or db.get('retryStatus') in ('maintenance', 'needs-review') or (old['status'] not in ('ready', 'accepted') and db.get('status') in ('backed-up', 'migrating', 'restoring', 'synchronized'))), 'Database recovery blocks new deployment')
            if (self.mcp_enabled(environment) or self.oa_dev(environment)) and old['status'] not in ('ready', 'accepted') and (old.get('stage') in ('mcp-applying', 'mcp-health') or (old.get('mcp') or {}).get('status') in ('applying', 'uncertain') or old.get('applicationChanged') and old.get('mcp')):
                require(not self.oa_dev(environment), 'Unresolved joint release requires administrator review')
                require(plan and plan.get('operation') == 'restore', 'Uncertain Dev MCP release requires read-only reconciliation and explicit bound restore')
                recovered.append(old['jobId'])
            require(not (old['status'] == 'running' and old.get('stage') in ('applying', 'health')), 'Active worker blocks new deployment')
            if old['status'] in ('pending', 'running', 'uncertain'):
                pid=old.get('workerPid')
                if type(pid) is int and pid > 0:
                    current=process_identity(pid)
                    recorded=old.get('workerIdentity')
                    valid=type(recorded) is dict and set(recorded) == {'bootId', 'startTime'} and all(type(v) is str for v in recorded.values())
                    require(current is None or (valid and current != recorded), 'Active worker blocks new deployment')
                else:
                    require(old['status'] == 'uncertain' or self.queued_expired(old), 'Unresolved job blocks new deployment')
        return recovered
    def start(self, body):
        obj(body, ['planId', 'confirmation', 'databaseRiskAccepted', 'mcpRestartAccepted', 'bundle'], ['planId', 'confirmation', 'databaseRiskAccepted'])
        require(body['confirmation'] is True and body['databaseRiskAccepted'] is True, 'Explicit confirmation and database risk acknowledgement required')
        key=identifier(body['planId'])
        with self.lock('plans'):
            plan=self.get('plan', key)
            self.authorize(plan['environment'])
            require(plan['actor'] == self.user, 'Plan belongs to another server identity')
            require(not any(k in plan for k in ('databaseMode', 'databaseForcePlan', 'databaseForcePreview', 'databasePreview')), 'Unknown database plan fields; request a new safe plan')
            if plan.get('jobId'):
                job=self.get('job', plan['jobId'])
                return self.public_job(job)
            require(time.time() <= plan['expiresAt'], 'Plan expired')
            mcp_required=self.mcp_enabled(plan['environment'])
            if self.oa_dev(plan['environment']):
                require(plan.get('deploymentMode') == 'oa-only' and 'mcpRequired' not in plan, 'OA-only migration required')
            if mcp_required:
                require(plan.get('mcpRequired') is True and body.get('mcpRestartAccepted') is True, 'Explicit Dev MCP restart and reconnect acknowledgement required')
                if plan.get('operation') == 'restore':
                    self.mcp_candidate(self.get('job', plan['sourceReleaseId']))
                self.mcp_preflight(build=plan.get('operation') != 'restore')
            else:
                require('mcpRestartAccepted' not in body, 'Dev MCP acknowledgement is only valid for OA team dev')
            if plan['environment'] == 'dev' and plan.get('operation') != 'restore':
                require('bundle' in body, 'Dev requires uploaded bundle')
                verify_bundle(body['bundle'], self.stage)
            else:
                require('bundle' not in body, 'Image reuse must not include bundle')
            with self.lock('operation-' + plan['environment'], blocking=False):
                recovered=self.new_operation_allowed(plan['environment'], plan)
                job_id=secrets.token_hex(16)
                token=secrets.token_hex(32)
                job={'jobId': job_id, 'planId': key, 'environment': plan['environment'], 'actor': self.user, 'status': 'pending', 'stage': 'queued', 'createdAt': int(time.time()), 'workerToken': token, 'recoveredMaintenance': recovered}
                if mcp_required:
                    job['mcpRestartAccepted']=True
                if self.oa_dev(plan['environment']):
                    job.update(deploymentMode='oa-only', head=plan['remote']['head'])
                if plan['environment'] == 'dev' and plan.get('operation') != 'restore':
                    job['bundle']=body['bundle']
                self.put('job', job_id, job)
                plan['jobId']=job_id
                self.put('plan', key, plan)
                self.spawn(job_id, token)
                self.keep_stage=True
            return self.public_job(job)
    def spawn(self, job_id, token):
        request={'profile': self.profile, 'action': '_worker', 'body': {'jobId': job_id, 'token': token}}
        encoded=base64.b64encode(json.dumps(request, separators=(',', ':')).encode()).decode()
        subprocess.Popen(['/usr/bin/python3', '-I', '-B', str(self.entry), encoded], env={**self.env, 'SUDO_USER': self.user, 'SUDO_UID': str(pwd.getpwnam(self.user).pw_uid)}, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
    def build(self, repo, head, job_id):
        if getattr(self, 'broker', False):
            import importlib.util
            validate_stage(self.entry)
            helper=self.stage / 'build.py'
            metadata=helper.lstat()
            require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == 0 and metadata.st_nlink == 1 and stat.S_IMODE(metadata.st_mode) == 0o600, 'Root-owned private build helper required')
            spec=importlib.util.spec_from_file_location('team_release_build', helper)
            module=importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module.build(self, repo, head, job_id, self.env['DSH_RELEASE_MYSQL_IMAGE'], mcp_python_image=self.env.get('DSH_RELEASE_MCP_IMAGE'))
        require((repo / 'backend/pom.xml').is_file() and (repo / 'package-lock.json').is_file(), 'Expected backend Maven and root npm layout required')
        for path in repo.rglob('*'):
            require(not path.is_symlink(), 'Symlinks in build context require manual review')
        bases=self.config['baseImages']
        backend=f'FROM {bases["mavenJava21"]} AS build\nWORKDIR /src\nCOPY backend/ ./\nRUN mvn -B package\nRUN set -eu; set -- target/*.jar; test "$#" -eq 1; cp "$1" /app.jar\nFROM {bases["java"]}\nLABEL org.opencontainers.image.revision="{head}"\nWORKDIR /app\nCOPY --from=build --chown=10001:10001 /app.jar /app/app.jar\nUSER 10001:10001\nENTRYPOINT ["java","-jar","/app/app.jar"]\n'
        frontend=f'FROM {bases["node"]} AS build\nWORKDIR /src\nCOPY . .\nRUN npm ci && npm run build\nFROM {bases["nginx"]}\nLABEL org.opencontainers.image.revision="{head}"\nCOPY --from=build /src/dist/ /usr/share/nginx/html/\n'
        (repo / '.dockerignore').write_text('.git\n**/.git\n**/node_modules\n**/target\ndist\n**/.env\n**/.env.*\n**/*.env\n**/.npmrc\n**/settings.xml\n**/*.pem\n**/*.key\n')
        images={}
        for service, text in (('api', backend), ('web', frontend)):
            dockerfile=repo / ('Release.' + service + '.Dockerfile')
            dockerfile.write_text(text)
            iid=repo.parent / (service + '.iid')
            tag='dsh-release-' + self.profile_id[:12] + '-' + service + ':' + identifier(job_id)
            self.run([self.config['docker'], 'build', '--pull=false', '--network=default', '--tag', tag, '--iidfile', str(iid), '-f', str(dockerfile), str(repo)], timeout=3600)
            images[service]=iid.read_text().strip()
        self.inspect_images(images)
        return images
    def worker(self, key, token):
        job=self.get('job', key)
        require(secrets.compare_digest(job.get('workerToken', ''), token) and job['status'] == 'pending', 'Invalid worker claim')
        self.authorize(job['environment'])
        require(job['actor'] == self.user, 'Worker identity mismatch')
        with self.lock('operation-' + job['environment']):
            job=self.get('job', key)
            require(job['status'] == 'pending', 'Job already claimed')
            plan=self.get('plan', job['planId'])
            self.last_failure_details=[]
            database=None
            backup=None
            migrating=False
            maintenance=False
            old_override=None
            mcp_required=self.mcp_enabled(plan['environment'])
            mcp_candidate=None
            application_attempted=False
            compose_attempted=False
            environment=plan['environment']
            def database_stage(stage):
                job.update(stage=stage)
                self.put('job', key, job)
            try:
                require(not any(k in plan for k in ('databaseMode', 'databaseForcePlan', 'databaseForcePreview', 'databasePreview')), 'Unknown database plan fields; request a new safe plan')
                job.update(status='running', stage='preflight', workerPid=os.getpid())
                try:
                    identity=process_identity(job['workerPid'])
                    if identity is not None:
                        job['workerIdentity']=identity
                except (OSError, Refused, ValueError, IndexError):
                    pass
                self.put('job', key, job)
                require(time.time() <= plan['expiresAt'], 'Plan expired before worker start')
                if self.oa_dev(environment):
                    require(job.get('deploymentMode') == plan.get('deploymentMode') == 'oa-only'
                            and 'mcpRequired' not in plan and 'mcpRestartAccepted' not in job, 'OA-only migration required')
                if self.mcp_enabled(environment):
                    require(job.get('mcpRestartAccepted') is True and plan.get('mcpRequired') is True, 'Dev MCP restart was not acknowledged')
                    if plan.get('operation') == 'restore':
                        self.mcp_candidate(self.get('job', plan['sourceReleaseId']))
                    self.mcp_preflight(build=plan.get('operation') != 'restore')
                override=self.active_override(environment)
                old_override=secure(self.roots[environment] / 'compose.override.yaml').read_text() if override else None
                current=self.config_snapshot(environment, override=override)
                require(digest(current) == plan['fingerprint'] and self.observe(environment) == plan['previous'], 'Compose or containers changed since plan')
                if environment == 'dev' and plan.get('operation') != 'restore':
                    job['stage']='building'
                    self.put('job', key, job)
                    with self.checkout(key, plan['remote']['head']) as (repo, _):
                        images=self.build(repo, plan['remote']['head'], key)
                        require(set(images) == set(self.app_services(environment)), 'Build image set mismatch')
                        self.inspect_images(images)
                        if mcp_required:
                            job['stage']='mcp-preparing'
                            self.put('job', key, job)
                            mcp_candidate=self.mcp_metadata(images['mcp'], plan['remote']['head'])
                            job['mcp']=self.mcp_snapshot(mcp_candidate)
                            require(job['mcp']['head'] == plan['remote']['head'] and job['mcp']['status'] == 'prepared', 'Dev MCP prepared source mismatch')
                            self.put('job', key, job)
                else:
                    source=self.get('job', plan['sourceReleaseId'])
                    require((self.restore_source(source, environment) if plan.get('operation') == 'restore' else self.promotion_source(source)) and {s: source['images'][s] for s in self.app_services(environment)} == plan['images'] and source['head'] == plan['remote']['head'], 'Promotion source mismatch')
                    images=plan['images']
                    self.inspect_images(images)
                    if mcp_required:
                        mcp_candidate=self.mcp_candidate(source)
                        job['mcp']=self.mcp_snapshot(mcp_candidate)
                        require(job['mcp']['head'] == plan['remote']['head'], 'Dev MCP restore source mismatch')
                        self.put('job', key, job)
                require(digest(self.config_snapshot(environment, override=override)) == plan['fingerprint'] and self.observe(environment) == plan['previous'], 'Deployment changed during build')
                if environment == 'test' and self.database_enabled():
                    dev_observed=self.observe('dev')
                    require(all(dev_observed[s]['healthy'] and dev_observed[s]['imageId'] == images[s]
                                for s in ('api', 'web')), 'Dev images changed since schema snapshot')
                    require(self.database('dev').snapshot() == plan['databaseSchema'], 'Dev schema changed since verified release; publish dev first')
                    require(plan.get('operation') != 'restore', 'Test image-only restore requires database compatibility review')
                    database_stage('db-preflight')
                    database=self.database('test')
                    database.progress=database_stage
                    require(plan.get('databaseMigrationVersion') == 2, 'New fast-schema migration plan required')
                    require(database.snapshot() == plan['databaseTargetSchema'], 'Test database changed since plan')
                    database.preflight()
                    database_stage('db-maintenance')
                    maintenance=True
                    job['maintenance']=True
                    self.put('job', key, job)
                    self.compose('test', ['stop', 'web', 'api'], override=override)
                    database.isolate_network()
                    job['database']={'status': 'migrating', 'mode': 'inplace-no-backup'}
                    database_stage('db-migrating')
                    migrating=True
                    # Every release owns its migration queue; historical archives are never replayed.
                    migration=database.fast_sync(plan['databaseSchema'], key)
                    require(database.snapshot() == plan['databaseSchema'], 'Schema verification failed')
                    job['database'].update(status='synchronized', migration=migration)
                    self.put('job', key, job)
                    database.restore_network()
                if self.oa_dev(environment):
                    require(self.active_override(environment) == override and self.config_snapshot(environment, override=override) == current
                            and self.observe(environment) == plan['previous'], 'Compose or containers changed during build')
                job.update(stage='applying', previous=plan['previous'], fingerprint=plan['fingerprint'], images=images, head=plan['remote']['head'], marker=secrets.token_hex(16))
                application_attempted=True
                if mcp_required:
                    job['applicationChanged']=True
                    job['mcp'].update(status='applying', restartUncertain=True)
                self.put('job', key, job)
                text=OVERRIDE_HEADER + 'services:\n' + ''.join('  ' + s + ':\n    image: ' + images[s] + '\n' for s in self.app_services(environment))
                atomic(self.roots[environment] / 'compose.override.yaml', text, raw=True)
                candidate=self.config_snapshot(environment, images, True)
                baseline=json.loads(json.dumps(current))
                for service in self.app_services(environment):
                    baseline['services'][service]['image']=images[service]
                require(candidate == baseline, 'Override changed non-image compose configuration')
                job['appliedFingerprint']=digest(candidate)
                self.put('job', key, job)
                compose_attempted=True
                self.compose(environment, ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', *self.app_services(environment)], images, True)
                job['stage']='health'
                self.put('job', key, job)
                deadline=time.monotonic() + 180
                while True:
                    try:
                        observed=self.observe(environment)
                        if self.matches(job, observed):
                            if mcp_required:
                                job['mcp']=self.verify_mcp(job['mcp'], job['head'], observed, plan['previous'])
                            break
                    except Refused:
                        pass
                    require(time.monotonic() < deadline, 'Health or image identity verification timed out')
                    time.sleep(2)
                if environment == 'dev' and self.database_enabled():
                    job['databaseSchema']=self.database('dev').snapshot()
                if database is not None:
                    require(database.snapshot() == plan['databaseSchema'], 'Schema verification failed after application start')
                migrating=False
                job.update(maintenance=False, status='ready', stage='awaiting-acceptance', observed=observed)
                self.put('job', key, job)
            except Exception as error:
                failed_stage=job.get('stage')
                details=self.deployment_failure_details(job) if failed_stage in ('applying', 'health') else list(getattr(self, 'last_failure_details', []))
                details=failure_details('\n'.join([*details, str(error)]))
                uncertain=application_attempted or failed_stage in ('applying', 'health')
                if mcp_required:
                    snapshot=dict(job.get('mcp') or {'head': plan['remote']['head'], 'deploymentMode': 'compose',
                                  'reconnectRequired': False, 'authAcceptance': 'pending-reconnect'})
                    snapshot['status']='uncertain' if uncertain else 'failed'
                    snapshot['reconnectRequired']=False
                    snapshot['restartUncertain']=compose_attempted
                    job['mcp']=snapshot
                    if application_attempted:
                        try:
                            job['observed']=self.observe(environment)
                            snapshot['reconnectRequired']=self.mcp_restart_changed(plan['previous'], job['observed'])
                            snapshot['restartUncertain']=False
                        except Exception:
                            job.pop('observed', None)
                job.update(status='uncertain' if uncertain else 'failed', errorDetails=details, error='Server operation failed; inspect read-only reconcile and server diagnostics', finishedAt=int(time.time()))
                if maintenance and database is not None:
                    job['maintenance']=True
                    self.put('job', key, job)
                    if migrating:
                        job.update(status='uncertain', stage='db-review-required')
                        job['database']['status']='needs-review'
                        try:
                            database.restore_network()
                        except Exception:
                            pass
                    else:
                        try:
                            database.recover_release(job, plan, old_override, None, atomic)
                            job.update(status='failed', maintenance=False, recoverySucceeded=True)
                        except Exception:
                            job.update(status='uncertain', maintenance=True, stage='db-restore-failed')
                self.put('job', key, job)
    @staticmethod
    def matches(job, observed):
        return (set(job.get('images', {})) in ({'api', 'web'}, {'api', 'web', 'mcp'})
                and all(observed.get(s, {}).get('healthy') is True and observed[s].get('imageId') == image for s, image in job['images'].items())
                and observed.get('db') == job.get('previous', {}).get('db'))
    def status(self, body):
        obj(body, ['jobId'])
        if 'jobId' in body:
            job=self.get('job', body['jobId'])
            self.authorize(job['environment'])
            return self.observed_public_job(job)
        values=[]
        for path in self.state.glob('job-*.json'):
            job=loads(secure(path).read_text())
            if job.get('actor') == self.user:
                values.append(job)
        values.sort(key=lambda j: j['createdAt'], reverse=True)
        return self.observed_public_job(values[0]) if values else {'status': 'idle'}
    def overview(self, body):
        obj(body, ['authorizedEnvironments'])
        environments=body.get('authorizedEnvironments', ['dev', 'test'])
        require(type(environments) is list and all(env in ('dev', 'test') for env in environments), 'Invalid overview environments')
        jobs=[]
        releases=[]
        for n, path in enumerate(self.state.glob('job-*.json')):
            require(n < 4096, 'Too many jobs; query explicit jobId')
            job=loads(secure(path).read_text())
            if job.get('environment') in environments:
                jobs.append(job)
            if self.promotion_source(job):
                releases.append(job)
        jobs.sort(key=lambda j: (j.get('createdAt', 0), j['jobId']), reverse=True)
        releases.sort(key=lambda j: (j.get('updatedAt', j.get('createdAt', 0)), j['jobId']), reverse=True)
        return {'jobs': [self.observed_public_job(job) for job in jobs[:20]], 'releaseId': releases[0]['jobId'] if releases else None}
    @staticmethod
    def public_job(job):
        keys=('jobId', 'environment', 'stage', 'createdAt', 'head', 'images', 'releaseId', 'actor')
        result={k: job[k] for k in keys if k in job}
        if job.get('deploymentMode') == 'oa-only' and job.get('environment') == 'dev':
            result['deploymentMode']='oa-only'
        result['status']='delivered' if job['status'] in ('ready', 'accepted') else job['status']
        result['accepted']=job['status'] == 'accepted'
        created=job.get('createdAt', 0)
        updated=job.get('updatedAt', job.get('finishedAt', created))
        result['updatedAt']=updated
        end=job.get('finishedAt', updated if job['status'] in ('ready', 'accepted', 'failed', 'uncertain') else int(time.time()))
        result['elapsedSeconds']=max(0, end - created)
        if type(job.get('mcp')) is dict:
            try:
                result['mcp']=Release.mcp_snapshot(job['mcp'], bound=False)
            except (Refused, TypeError, ValueError):
                result['mcp']={'status': 'uncertain', 'authAcceptance': 'pending-reconnect'}
        if type(job.get('observed')) is dict:
            result['observed']={service: {key: row[key] for key in ('containerId', 'imageId', 'healthy', 'present', 'startedAt', 'restartCount') if key in row}
                                for service, row in job['observed'].items() if service in ('api', 'web', 'mcp', 'db') and type(row) is dict}
        if 'database' in job:
            database=job['database'] or {}
            result['database']={'status': database.get('status')}
            if type(database.get('backup')) is dict:
                result['database']['backup']={k: database['backup'][k] for k in ('id', 'createdAt') if k in database['backup']}
            migration=database.get('migration')
            if type(migration) is dict and type(migration.get('migrationId')) is str and re.fullmatch('[a-f0-9]{32}', migration['migrationId']):
                result['database']['migration']={k: migration[k] for k in ('migrationId', 'status', 'imported', 'pending', 'total') if k in migration}
            if database.get('retryStatus') in ('maintenance', 'complete', 'needs-review'):
                result['database']['retryStatus']=database['retryStatus']
        if job.get('stage') in ('db-restored', 'db-restore-failed'):
            restored=job['stage'] == 'db-restored'
            summary=('本次发布失败，test 数据库已恢复，原应用保持停止待核对。' if restored and not job.get('recoverySucceeded') else '本次发布失败；数据库和原应用已恢复，验证可用。'
                       if restored else '恢复失败；维护中，禁止重复发布，需人工恢复。')
            result.update(errorCode='DATABASE_RESTORED' if restored else 'DATABASE_RESTORE_FAILED',
                          errorSummary=summary, error=summary, maintenance=not job.get('recoverySucceeded', False))
            return result
        if job['status'] in ('failed', 'uncertain'):
            code='DELIVERY_UNCERTAIN' if job['status'] == 'uncertain' else 'BUILD_FAILED' if job.get('stage') == 'building' else 'RELEASE_FAILED'
            details=failure_details('\n'.join(x for x in job.get('errorDetails', []) if isinstance(x, str)))
            stages={'building': '服务器编译', 'applying': '更新服务', 'health': '健康检查',
                      'mcp-preparing': 'Dev MCP 准备', 'mcp-applying': 'Dev MCP 更新', 'mcp-health': 'Dev MCP 联合检查',
                      'db-preflight': '数据库结构预检查', 'db-maintenance': '进入维护阶段',
                      'db-backup': 'test 数据库备份', 'db-backup-verify': '备份恢复验证',
                      'db-backup-cleanup': '旧备份清理', 'db-migrating': '数据库结构同步'}
            summary=stages.get(job.get('stage'), '服务器执行') + '失败。' + ('实际错误：' + '；'.join(details) + '。' if details else '未提取到具体错误；请查看受控日志。')
            if job.get('recoverySucceeded'):
                result['maintenance']=False
                summary += 'test 已恢复发布前应用并验证可用。'
            if job.get('maintenance'):
                summary += ('原库可能已改变；无全库备份，不自动回滚，请核对归档。' if job.get('stage') == 'db-review-required' else 'test 应用保持停止，请核对后恢复服务。')
                result['maintenance']=True
            if job['status'] == 'uncertain':
                summary += '状态待核对，不要重复发布。'
            result.update(errorCode=code, errorSummary=summary, errorDetails=details, error=summary)
        return result
    def migration_report(self, body):
        obj(body, ['jobId', 'offset', 'limit'], ['jobId'])
        job=self.get('job', identifier(body['jobId']))
        require(job.get('environment') == 'test' and self.database_enabled(), 'Test migration job required')
        self.authorize('test')
        migration=job.get('database', {}).get('migration', {})
        require(type(migration.get('migrationId')) is str, 'Migration report unavailable')
        with self.lock('operation-test', blocking=False):
            report=self.database('test').migration_report(migration['migrationId'], body.get('offset', 0), body.get('limit', 50))
            return {**report, 'retryStatus': job.get('database', {}).get('retryStatus')}
    def migration_retry(self, body):
        obj(body, ['jobId', 'confirmation', 'corrections'], ['jobId', 'confirmation', 'corrections'])
        require(body['confirmation'] is True and type(body['corrections']) is list and len(body['corrections']) <= 100, 'Explicit bounded migration retry required')
        self.authorize('test')
        require(self.database_enabled(), 'Test database migration required')
        with self.lock('operation-test', blocking=False):
            job=self.get('job', identifier(body['jobId']))
            require(job.get('environment') == 'test' and job.get('status') in ('ready', 'accepted'), 'Healthy completed test job required')
            migration=job.get('database', {}).get('migration', {})
            require(type(migration.get('migrationId')) is str, 'Migration report unavailable')
            self.new_operation_allowed('test')
            deliveries=[]
            for path in self.state.glob('job-*.json'):
                other=loads(secure(path).read_text())
                if other.get('environment') == 'test':
                    if other.get('status') in ('ready', 'accepted'):
                        deliveries.append(other)
            require(max(deliveries, key=lambda item: (item.get('createdAt', 0), item['jobId']))['jobId'] == job['jobId'], 'Only latest test delivery permits migration retry')
            observed=self.observe('test')
            require(self.matches(job, observed), 'Test images changed or services are unhealthy')
            override=self.active_override('test')
            require(digest(self.config_snapshot('test', override=override)) == job.get('appliedFingerprint'), 'Test deployment changed since release')
            database=self.database('test')
            database.preflight()
            job['database']['retryStatus']='maintenance'
            self.put('job', job['jobId'], job)
            try:
                self.compose('test', ['stop', 'web', 'api'], override=override)
                database.isolate_network()
                job['database']['migration']=database.retry_migration(migration['migrationId'], body['corrections'])
                self.put('job', job['jobId'], job)
                database.restore_network()
                self.compose('test', ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'api', 'web'], override=override)
                deadline=time.monotonic() + 180
                while True:
                    if self.matches(job, self.observe('test')):
                        break
                    require(time.monotonic() < deadline, 'Health verification timed out after migration retry')
                    time.sleep(2)
                job['database']['retryStatus']='complete'
                self.put('job', job['jobId'], job)
                return job['database']['migration']
            except Exception:
                try:
                    database.restore_network()
                except Exception:
                    pass
                job['database']['retryStatus']='needs-review'
                job.update(status='uncertain', stage='db-retry-review', maintenance=True)
                self.put('job', job['jobId'], job)
                raise Refused('Migration retry needs review; query report before retrying')
    def reconcile(self, body):
        obj(body, ['jobId'], ['jobId'])
        job=self.get('job', body['jobId'])
        self.authorize(job['environment'])
        observed=self.observe(job['environment'])
        override=self.active_override(job['environment'])
        config=self.config_snapshot(job['environment'], override=override)
        result={**self.observed_public_job(job), 'observed': observed, 'matchesRecordedImages': self.matches(job, observed) if job.get('images') and job.get('previous') else False, 'matchesRecordedCompose': digest(config) == job.get('appliedFingerprint'), 'readOnly': True}
        if self.mcp_enabled(job['environment']):
            result['matchesRecordedMcp']=False
            try:
                result['mcp']=self.verify_mcp(job.get('mcp'), job.get('head'), observed, job.get('previous'))
                result['matchesRecordedMcp']=True
            except Exception:
                if type(result.get('mcp')) is dict:
                    result['mcp']={**result['mcp'], 'status': 'uncertain'}
        return result
    def accept(self, body):
        obj(body, ['jobId', 'confirmation'], ['jobId', 'confirmation'])
        require(body['confirmation'] is True, 'Explicit acceptance required')
        key=identifier(body['jobId'])
        job=self.get('job', key)
        self.authorize(job['environment'])
        with self.lock('operation-' + job['environment']):
            job=self.get('job', key)
            require(job['status'] in ('ready', 'accepted'), 'Only a healthy ready job can be accepted')
            result=self.reconcile({'jobId': key})
            require(result['matchesRecordedImages'] and result['matchesRecordedCompose'], 'Acceptance state drift')
            release={'releaseId': key, 'environment': job['environment'], 'accepted': True, 'images': job['images'], 'head': job['head'], 'jobId': key, 'acceptedByUnixUser': self.user}
            if self.mcp_enabled(job['environment']):
                require(result.get('matchesRecordedMcp') is True, 'Dev MCP acceptance state drift')
                job['mcp']=result['mcp']
                release['mcp']=result['mcp']
            self.put('release', key, release)
            job.update(status='accepted', releaseId=key)
            self.put('job', key, job)
            return self.public_job(job)
    def dispatch(self, request):
        obj(request, ['profile', 'action', 'body'], ['profile', 'action', 'body'])
        require(request['profile'] == self.profile, 'Profile mismatch')
        action=request['action']
        require(type(action) is str and action in ('check', 'promote', 'start', 'status', 'query', 'overview', 'restore', 'accept', 'reconcile', 'migration_report', 'migration_retry', '_worker'), 'Unknown action')
        require(type(request['body']) is dict, 'Object body required')
        if action == '_worker':
            body=obj(request['body'], ['jobId', 'token'], ['jobId', 'token'])
            require(type(body['token']) is str and re.fullmatch(r'[a-f0-9]{64}', body['token']), 'Invalid worker token')
            self.worker(identifier(body['jobId']), body['token'])
            return {'worker': 'finished'}
        return getattr(self, 'status' if action == 'query' else action)(request['body'])
def main():
    service=None
    try:
        require(len(sys.argv) == 2 and len(sys.argv[1]) <= 32768, 'One base64 JSON argument required')
        data=base64.b64decode(sys.argv[1], validate=True)
        require(len(data) <= 16384, 'Request too large')
        request=loads(data.decode('utf-8'))
        obj(request, ['profile', 'action', 'body'], ['profile', 'action', 'body'])
        service=Release(request['profile'])
        result=service.dispatch(request)
        output=json.dumps(result, separators=(',', ':'))
        require(len(output.encode()) < 65536, 'Response too large')
        print(output)
        return 0
    except Exception as error:
        message=str(error) if isinstance(error, Refused) else 'Temporary release refused; inspect server diagnostics'
        print(json.dumps({'error': message}, separators=(',', ':')))
        return 1
    finally:
        if service is not None:
            service.cleanup()
if __name__ == '__main__':
    sys.exit(main())
