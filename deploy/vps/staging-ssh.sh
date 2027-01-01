# Shared by the trusted staging sender and production release verifier.

fail() { printf '%s\n' "$1" >&2; exit 1; }
id_pattern='[0-9]{8}-[0-9]{4}-[0-9a-f]{12}'

setup_ssh() {
    local key_name=$2
    user=$1
    host=${STAGING_SSH_HOST:-staging.myteam7.com}
    port=${STAGING_SSH_PORT:-22}
    known_hosts=${STAGING_KNOWN_HOSTS:-$(dirname -- "$(realpath -- "$0")")/staging-known-hosts}
    [[ $host =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ && $port =~ ^[1-9][0-9]{0,4}$ && $port -le 65535 ]] || fail 'Invalid SSH host or port.'
    [[ -f $known_hosts ]] || fail 'Known hosts file is missing.'
    if grep -q STAGING_HOST_KEY "$known_hosts"; then
        fail 'The owner must replace STAGING_HOST_KEY with the verified staging host key.'
    fi
    # GitHub runners cannot always resolve the name. Use the fixed address, but verify the pinned key of the name.
    # A selected test host never uses the fixed address.
    ssh_address=()
    curl_address=()
    if [[ -z ${STAGING_SSH_HOST:-} ]]; then
        address=$(dirname -- "$(realpath -- "$0")")/server-address
        [[ -f $address && -r $address ]] || fail 'Server address file is missing.'
        address=$(<"$address")
        [[ $address =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || fail 'Invalid server address.'
        ssh_address=(-o "HostName=$address" -o "HostKeyAlias=$host")
        curl_address=(--resolve "$host:443:$address")
    fi
    [[ -n ${!key_name:-} ]] || fail "$key_name is missing."
    umask 077
    key=$(mktemp)
    trap 'rm -f -- "$key"' EXIT
    trap 'exit 1' HUP INT TERM
    printf '%s\n' "${!key_name}" > "$key"
    unset "$key_name"
}

setup_staging_ssh() {
    setup_ssh deploy STAGING_SSH_KEY
}

remote() {
    local limit=$1
    shift
    timeout --kill-after=5s "$limit" ssh -F /dev/null -T -p "$port" -i "$key" \
        -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityAgent=none \
        -o ForwardAgent=no -o ClearAllForwardings=yes -o StrictHostKeyChecking=yes \
        -o "UserKnownHostsFile=$known_hosts" -o GlobalKnownHostsFile=/dev/null \
        -o HostKeyAlgorithms=ssh-ed25519 -o UpdateHostKeys=no -o ConnectTimeout=10 \
        -o ServerAliveInterval=15 -o ServerAliveCountMax=3 "${ssh_address[@]}" -l "$user" -- "$host" "$@"
}

# Read the exact status format from the installed release manager.
read_status() {
    local status index=2 pattern
    local -a lines
    status=$(remote 60 status < /dev/null) || fail 'Cannot read staging status. Repeat the run when staging is available.'
    printf '%s\n' "$status"
    mapfile -t lines <<< "$status"
    pattern="^Staging current: ($id_pattern|none); previous: ($id_pattern|none)\.$"
    [[ ${lines[0]:-} =~ $pattern ]] || fail 'Unexpected staging status. Ask the owner to check step 13.'
    current=${BASH_REMATCH[1]}
    previous=${BASH_REMATCH[2]}
    [[ ${lines[1]:-} =~ ^Maintenance\ active:\ (yes|no)\.$ ]] || fail 'Unexpected staging status. Ask the owner to check step 13.'
    maintenance=${BASH_REMATCH[1]}
    candidate=none
    operation=none
    pending=none
    if [[ $maintenance == yes ]]; then
        pattern="^Maintenance release: ($id_pattern|none)\.$"
        [[ ${lines[2]:-} =~ $pattern ]] || fail 'Unexpected staging status. Ask the owner to check step 13.'
        candidate=${BASH_REMATCH[1]}
        [[ ${lines[3]:-} =~ ^Maintenance\ operation:\ (deploy|seed|reset|load-data)\.$ ]] || fail 'Unexpected staging status. Ask the owner to check step 13.'
        operation=${BASH_REMATCH[1]}
        index=4
    fi
    pattern="^Pending upload: ($id_pattern)\.$"
    if [[ ${lines[index]:-} =~ $pattern ]]; then
        pending=${BASH_REMATCH[1]}
        index=$((index + 1))
    fi
    [[ ${#lines[@]} == "$((index + 1))" && ${lines[index]:-} =~ ^Service\ active:\ (yes|no)\.$ ]] || fail 'Unexpected staging status. Ask the owner to check step 13.'
    active=${BASH_REMATCH[1]}
}
