import { useState } from 'react'
import { setAdminPassword } from '../lib/auth'

export default function ResetAdminPasswordPage() {
    const [password, setPassword] = useState('')
    const [confirm, setConfirm] = useState('')
    const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
    const [error, setError] = useState('')

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault()
        setError('')
        if (password.length < 6) { setError('Lösenordet måste vara minst 6 tecken.'); return }
        if (password !== confirm) { setError('Lösenorden matchar inte.'); return }
        setStatus('loading')
        try {
            await setAdminPassword(password)
            setStatus('done')
        } catch {
            setStatus('error')
            setError('Något gick fel. Kontrollera Supabase-anslutningen.')
        }
    }

    return (
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f5f5f5' }}>
            <div style={{ background: '#fff', padding: '2rem', borderRadius: '8px', boxShadow: '0 2px 12px rgba(0,0,0,0.1)', width: '100%', maxWidth: '400px' }}>
                <h1 style={{ marginBottom: '1.5rem', fontSize: '1.25rem', fontWeight: 700 }}>Återställ admin-lösenord</h1>

                {status === 'done' ? (
                    <div style={{ color: 'green', fontWeight: 600 }}>
                        ✓ Lösenordet är uppdaterat! Du kan nu logga in på <a href="/admin">/admin</a>.<br /><br />
                        <strong>Kom ihåg att ta bort den här sidan!</strong>
                    </div>
                ) : (
                    <form onSubmit={handleSubmit}>
                        <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.9rem' }}>Nytt lösenord</label>
                        <input
                            type="password"
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            style={{ width: '100%', padding: '0.5rem', marginBottom: '1rem', border: '1px solid #ccc', borderRadius: '4px', boxSizing: 'border-box' }}
                            autoFocus
                        />
                        <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.9rem' }}>Bekräfta lösenord</label>
                        <input
                            type="password"
                            value={confirm}
                            onChange={e => setConfirm(e.target.value)}
                            style={{ width: '100%', padding: '0.5rem', marginBottom: '1rem', border: '1px solid #ccc', borderRadius: '4px', boxSizing: 'border-box' }}
                        />
                        {error && <p style={{ color: 'red', marginBottom: '1rem', fontSize: '0.9rem' }}>{error}</p>}
                        <button
                            type="submit"
                            disabled={status === 'loading'}
                            style={{ width: '100%', padding: '0.6rem', background: '#1a1a1a', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 600 }}
                        >
                            {status === 'loading' ? 'Sparar...' : 'Spara nytt lösenord'}
                        </button>
                    </form>
                )}
            </div>
        </div>
    )
}
