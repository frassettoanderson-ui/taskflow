<?php

declare(strict_types=1);

namespace App\Fiscal\Danfe;

/**
 * Troca temporária do nome do emitente no DOM que o sped-da usa para desenhar o DANFE/DANFCE.
 * Só mexe na cópia em memória (o XML autorizado guardado não muda) e devolve os valores
 * originais logo depois de desenhar o cabeçalho — canhoto e demais quadros seguem com a razão social.
 */
final class NomeFantasia
{
    /** @return array<int, array{0:\DOMElement,1:string}> valores originais para restaurar */
    public static function aplicar(?\DOMElement $emit, ?\DOMElement $enderEmit, bool $razaoNoEndereco): array
    {
        if ($emit === null) {
            return [];
        }
        $xNome = $emit->getElementsByTagName('xNome')->item(0);
        $xFant = $emit->getElementsByTagName('xFant')->item(0);
        $fantasia = trim((string) ($xFant?->textContent ?? ''));
        if (!$xNome instanceof \DOMElement || $fantasia === '') {
            return [];
        }
        $razao = (string) $xNome->textContent;
        $originais = [[$xNome, $razao]];
        $fantasiaMaiuscula = mb_strtoupper($fantasia, 'UTF-8');
        if ($razaoNoEndereco) {
            // DANFE (NF-e): fantasia no lugar do nome em destaque; a razão social abre o bloco do endereço
            $xNome->textContent = $fantasiaMaiuscula;
            $xLgr = $enderEmit?->getElementsByTagName('xLgr')->item(0);
            if ($xLgr instanceof \DOMElement) {
                $originais[] = [$xLgr, (string) $xLgr->textContent];
                $xLgr->textContent = $razao . "\n" . $xLgr->textContent;
            }
        } else {
            // DANFCE (NFC-e): fantasia na primeira linha, razão social na seguinte
            $xNome->textContent = $fantasiaMaiuscula . "\n" . $razao;
        }
        return $originais;
    }

    /** @param array<int, array{0:\DOMElement,1:string}> $originais */
    public static function restaurar(array $originais): void
    {
        foreach ($originais as [$no, $valor]) {
            $no->textContent = $valor;
        }
    }
}
