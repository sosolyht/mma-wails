// One line-drawn set, so every icon has the same weight.
const PATHS = {
    profiles: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20c.4-3.6 3-6 6.5-6s6.100 2.400 6.500 6M16 4.600a3.200 3.200 0 0 1 0 6M18 14.600c2 .8 3.200 2.700 3.500 5.400',
    proxy: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01M12 7h5M12 17h5',
    map: 'M9 4.5 3 7v13l6-2.5 6 2.5 6-2.5V4.5L15 7 9 4.5ZM9 4.5v13M15 7v13',
    settings: 'M4 7h9M19 7h1M4 17h1M11 17h9M16 4.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5ZM8 14.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5Z',
    search: 'M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13ZM15.500 15.500 20 20',
    desktop: 'M3 4h18v12H3zM9 20h6M12 16v4',
    phone: 'M7 2.500h10v19H7zM11 18.500h2',
    tablet: 'M5 3h14v18H5zM10 18.500h4',
    fingerprint: 'M6 9.500a6 6 0 0 1 12 0c0 4 0 6-1 9M9 20c.8-2.500 1-5 1-9a2 2 0 0 1 4 0c0 4-.2 7-1 10M6 13c0 2 0 3.500-.6 5',
    bolt: 'M13 3 5 13.500h6L10 21l8-10.500h-6L13 3Z',
    note: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3',
    usage: 'M4 19V9M9 19V5M14 19v-8M19 19v-4M2 19h20',
    log: 'M4 6h16M4 12h16M4 18h10',
    import: 'M12 3v12M7.500 10.500 12 15l4.500-4.500M4 20h16',
    plus: 'M12 5v14M5 12h14',
    save: 'M4 4h12l4 4v12H4zM8 4v5h7V4M8 20v-6h8v6',
    dice: 'M4 4h16v16H4zM8.500 8.500h.01M15.500 8.500h.01M12 12h.01M8.500 15.500h.01M15.500 15.500h.01',
};

const SOLID = {
    play: 'M8 5.500v13l10.500-6.500z',
    stop: 'M7 7h10v10H7z',
};

export default function Icon({name, size = 16}: {name: keyof typeof PATHS | keyof typeof SOLID, size?: number}) {
    const solid = name in SOLID;
    return (
        <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
             fill={solid ? 'currentColor' : 'none'} stroke={solid ? 'none' : 'currentColor'}
             strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d={{...PATHS, ...SOLID}[name]}/>
        </svg>
    );
}
