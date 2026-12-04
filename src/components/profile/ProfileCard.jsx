import React from 'react';
import {
  Camera, Settings, ShieldCheck, ShieldAlert, FileText, ScrollText, Network, MapPin
} from 'lucide-react';

// Tarjeta de identidad del perfil. Es solo presentación: la subida de la foto,
// el formulario de edición y los ajustes los sigue manejando App.jsx (llegan
// por props). Misma línea visual que el resto de la app: obsidiana, hairline
// neutro, filo de brasa arriba y el naranja solo como acento.

// Una fila de datos: icono en cápsula + etiqueta mono + valor.
const Fila = ({ icon: Icono, label, children, warn = false }) => (
  <div style={{
    display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left',
    padding: '11px 2px', borderTop: '1px solid var(--line)'
  }}>
    <span style={{
      width: 30, height: 30, flexShrink: 0, borderRadius: 9,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      color: warn ? '#f59e0b' : 'var(--accent-light)',
      background: warn ? 'rgba(245,158,11,0.10)' : 'rgba(255,122,26,0.08)',
      border: `1px solid ${warn ? 'rgba(245,158,11,0.30)' : 'rgba(255,122,26,0.22)'}`
    }}>
      <Icono size={15} strokeWidth={1.6} />
    </span>
    <div style={{ flex: 1, minWidth: 0 }}>
      <p className="eyebrow" style={{ margin: 0, fontSize: 9 }}>{label}</p>
      <p style={{
        margin: '2px 0 0', fontSize: '0.78rem', fontWeight: 500, lineHeight: 1.35,
        color: warn ? '#f59e0b' : 'var(--text-primary)', wordBreak: 'break-word'
      }}>
        {children}
      </p>
    </div>
  </div>
);

// Cápsula pequeña (nivel, certificación)
const Capsula = ({ icon: Icono, color, bg, borde, children, className }) => (
  <span className={className} style={{
    display: 'inline-flex', alignItems: 'center', gap: 6,
    padding: '4px 12px', borderRadius: 100, color, background: bg, border: `1px solid ${borde}`,
    fontSize: '0.68rem', fontWeight: 700, letterSpacing: '1px', textTransform: 'uppercase'
  }}>
    {Icono && <Icono size={13} strokeWidth={1.8} />}
    {children}
  </span>
);

const ProfileCard = ({
  user,
  level,
  sedeLabel = null,            // solo distribuidores con sede válida
  parentDistributorName = null, // solo vendedores
  termsDate = null,
  settingsOpen,
  onToggleSettings,
  onAvatarClick,
  editing = false,
  editForm = null
}) => {
  const esAdmin = user?.role === 'SUPER_ADMIN';
  const certificado = !!user?.is_certified;
  const inicial = (user?.full_name || 'U').trim().charAt(0).toUpperCase();

  return (
    <div className="card" style={{
      position: 'relative', textAlign: 'center',
      padding: '1.7rem 1.25rem 0.5rem', marginTop: '0.4rem'
    }}>
      {/* Ajustes */}
      <button
        onClick={onToggleSettings}
        title="Ajustes de Perfil"
        aria-label="Ajustes de Perfil"
        aria-expanded={!!settingsOpen}
        style={{
          position: 'absolute', top: 14, right: 14, width: 36, height: 36, borderRadius: '50%',
          display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
          color: settingsOpen ? 'var(--on-accent)' : 'var(--accent-light)',
          background: settingsOpen ? 'var(--accent)' : 'rgba(245,236,229,0.04)',
          border: `1px solid ${settingsOpen ? 'var(--accent)' : 'var(--line-strong)'}`,
          transition: 'all 0.2s ease', zIndex: 2
        }}
      >
        <Settings size={17} strokeWidth={1.7} />
      </button>

      {/* Foto: anillo degradado con aire entre el anillo y la imagen */}
      <div
        onClick={onAvatarClick}
        title="Haga clic para subir foto de perfil"
        style={{ position: 'relative', width: 104, height: 104, margin: '0 auto 1.1rem', cursor: 'pointer' }}
      >
        <div style={{
          position: 'absolute', inset: -8, borderRadius: '50%', background: 'var(--accent)',
          opacity: 0.16, filter: 'blur(16px)'
        }} />
        <div style={{
          position: 'relative', width: '100%', height: '100%', borderRadius: '50%', padding: 2,
          background: 'conic-gradient(from 200deg, var(--accent-light), var(--accent-dark) 38%, rgba(255,122,26,0.14) 62%, var(--accent-light))'
        }}>
          <div style={{
            width: '100%', height: '100%', borderRadius: '50%',
            border: '4px solid var(--bg-primary)', overflow: 'hidden',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: user?.avatar_url
              ? `url(${user.avatar_url}) center/cover no-repeat`
              : 'radial-gradient(120% 120% at 30% 15%, #2a1a0f 0%, #130d09 70%)'
          }}>
            {!user?.avatar_url && (
              <span style={{
                fontFamily: 'var(--font-heading)', fontStyle: 'italic', fontWeight: 600,
                fontSize: '2.5rem', lineHeight: 1, paddingRight: 4,
                background: 'var(--accent-gradient)', WebkitBackgroundClip: 'text',
                backgroundClip: 'text', WebkitTextFillColor: 'transparent'
              }}>
                {inicial}
              </span>
            )}
          </div>
        </div>
        <span style={{
          position: 'absolute', right: 0, bottom: 2, width: 30, height: 30, borderRadius: '50%',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--accent-light)', background: 'var(--bg-secondary)',
          border: '1px solid var(--accent-glow)', boxShadow: '0 4px 12px rgba(0,0,0,0.5)'
        }}>
          <Camera size={14} strokeWidth={1.8} />
        </span>
      </div>

      {editing ? (
        <div style={{ paddingBottom: '1rem' }}>{editForm}</div>
      ) : (
        <>
          <h2 style={{
            margin: 0, textTransform: 'uppercase', fontSize: '1.3rem',
            fontFamily: 'var(--font-heading)', letterSpacing: '2px', lineHeight: 1.2
          }}>
            {user?.full_name}
          </h2>
          {/* A los distribuidores no se les muestra el correo (como antes) */}
          {user?.role !== 'DISTRIBUTOR' && user?.email && (
            <p style={{ margin: '5px 0 0', fontSize: '0.78rem', opacity: 0.55, wordBreak: 'break-all' }}>
              {user.email}
            </p>
          )}

          {/* Nivel y certificación */}
          <div style={{
            display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8,
            margin: '1.05rem 0 1.15rem'
          }}>
            <Capsula
              className="pulse-glow"
              color="var(--accent-light)" bg="rgba(255,122,26,0.12)" borde="var(--accent-glow)"
            >
              {level}
            </Capsula>
            {!esAdmin && (
              certificado
                ? <Capsula icon={ShieldCheck} color="var(--success)" bg="rgba(30,224,160,0.08)" borde="rgba(30,224,160,0.28)">Certificado</Capsula>
                : <Capsula icon={ShieldAlert} color="#f59e0b" bg="rgba(245,158,11,0.08)" borde="rgba(245,158,11,0.28)">Certificación pendiente</Capsula>
            )}
          </div>

          {/* Datos de la cuenta */}
          {(!esAdmin || sedeLabel) && (
            <div style={{ marginTop: '0.2rem' }}>
              {sedeLabel && (
                <Fila icon={MapPin} label="Sede oficial">{sedeLabel}</Fila>
              )}
              {parentDistributorName && (
                <Fila icon={Network} label="Red de distribución">{parentDistributorName}</Fila>
              )}
              {!esAdmin && (
                <Fila icon={FileText} label="RUC" warn={!user?.ruc}>
                  {user?.ruc
                    ? user.ruc
                    : 'Sin RUC — agrégalo en “Editar Perfil” para poder facturar tus pagos'}
                </Fila>
              )}
              {!esAdmin && termsDate && (
                <Fila icon={ScrollText} label="Términos aceptados">{termsDate}</Fila>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default ProfileCard;
