import base64, json, sys, subprocess

# Get API key
with open('/home/ubuntu-desktop/.hermes/.env') as f:
    for line in f:
        if line.startswith('OPENCODE_GO_API_KEY='):
            api_key = line.strip().split('=', 1)[1]
            break

# Encode image
with open('/home/ubuntu-desktop/.hermes/image_cache/img_7e3cbb93ff59.jpg', 'rb') as f:
    img_b64 = base64.b64encode(f.read()).decode()

print(f"API Key: {api_key[:12]}...")
print(f"Image size: {len(img_b64)} chars base64")

models = ['glm-5', 'mimo-v2-omni', 'qwen3.6-plus']

for model in models:
    payload = {
        "model": model,
        "messages": [
            {"role": "user", "content": [
                {"type": "text", "text": "Décris cette image en 1 phrase."},
                {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img_b64}"}}
            ]}
        ],
        "stream": False
    }

    cmd = [
        'curl', '-s', '-X', 'POST',
        'https://opencode.ai/zen/go/v1/chat/completions',
        '-H', 'Content-Type: application/json',
        '-H', f'Authorization: Bearer {api_key}',
        '-d', json.dumps(payload)
    ]

    result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    try:
        data = json.loads(result.stdout)
        content = data.get('choices', [{}])[0].get('message', {}).get('content', 'NO_CONTENT')
        error = data.get('error', {}).get('message', '')
        print(f"\n=== {model} ===")
        if error:
            print(f"ERROR: {error[:200]}")
        else:
            print(f"OK: {content[:300]}")
    except Exception as e:
        print(f"\n=== {model} ===")
        print(f"PARSE ERROR: {e}")
        print(f"Raw: {result.stdout[:200]}")
